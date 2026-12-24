#!/usr/bin/env python3
"""Cloudflare usage report for every account your API tokens can read.

Python 3.10+, stdlib only. See README.md for setup.

  ./cfusage.py accounts                     accounts, plans, billing cycle, recent invoices
  ./cfusage.py run [--days N|--previous]    collect + report -> reports/<date>/report.md
  ./cfusage.py report reports/<date>        re-render a report from saved usage.json
  ./cfusage.py drill ACCOUNT KIND ID        one resource broken down by day / object / type
  ./cfusage.py gql ACCOUNT 'selection'      raw GraphQL against one account ($a $s $u bound)
  ./cfusage.py code [DIR...]                map deployed Worker names to local wrangler configs
  ./cfusage.py selftest
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = "https://api.cloudflare.com/client/v4"
PRICING = json.loads((HERE.parent / "pricing.json").read_text())["metrics"]
SERVICES = HERE / "services.json"
UTC = timezone.utc


def load_env(path):
    p = Path(os.path.expanduser(path))
    if not p.is_file():
        return
    for line in p.read_text().splitlines():
        m = re.match(r"\s*(?:export\s+)?([A-Za-z_]\w*)=(.*)$", line)
        if m and m[1] not in os.environ:
            os.environ[m[1]] = m[2].strip().strip("\"'")


def tokens():
    load_env(HERE / ".env")
    for f in os.environ.get("CF_ENV_FILES", "").split(","):
        if f.strip():
            load_env(f.strip())
    names = [n.strip() for n in os.environ.get("CF_TOKEN_VARS", "CF_API_TOKEN").split(",") if n.strip()]
    found = [(n, os.environ[n]) for n in names if os.environ.get(n)]
    if not found:
        sys.exit(f"No Cloudflare token found in {', '.join(names)}. See cli/README.md.")
    return found


class CFError(Exception):
    pass


def http(token, path, body=None):
    req = urllib.request.Request(
        f"{API}/{path}",
        json.dumps(body).encode() if body is not None else None,
        {"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return json.load(e)
        except Exception:
            return {"success": False, "errors": [{"message": f"HTTP {e.code}"}]}


def rest(token, path, all_pages=True):
    out, page = [], 1
    while True:
        sep = "&" if "?" in path else "?"
        d = http(token, path if page == 1 else f"{path}{sep}page={page}")
        if not d.get("success"):
            raise CFError(f"{path}: {d.get('errors')}")
        r = d["result"]
        if not isinstance(r, list):
            return r
        out += r
        pages = (d.get("result_info") or {}).get("total_pages") or 1
        if not all_pages or page >= pages:
            return out
        page += 1


GQL = "query($a:string!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){%s}}}"


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def gql(token, acct, selection, since, until):
    d = http(token, "graphql", {"query": GQL % selection, "variables": {"a": acct, "s": iso(since), "u": iso(until)}})
    if d.get("errors"):
        raise CFError("; ".join(e.get("message", "?") for e in d["errors"]))
    return d["data"]["viewer"]["accounts"][0]


def groups(token, acct, since, until, dataset, dims, sel, filt=""):
    q = f"x:{dataset}(limit:10000,filter:{{datetime_geq:$s,datetime_leq:$u{filt}}}){{dimensions{{{dims}}} {sel}}}"
    rows = []
    for g in gql(token, acct, q, since, until)["x"]:
        row = dict(g.get("dimensions") or {})
        for blk in ("sum", "max", "avg"):
            for k, v in (g.get(blk) or {}).items():
                row[k if blk == "sum" else f"{blk}_{k}"] = v
        if "count" in g:
            row["count"] = g["count"]
        rows.append(row)
    if len(rows) >= 10000:
        print(f"  warning: {dataset} hit 10000 rows, totals are partial", file=sys.stderr)
    return rows


def discover():
    """Every account reachable by any configured token (first token wins)."""
    accts = {}
    for name, tok in tokens():
        try:
            for a in rest(tok, "accounts?per_page=50"):
                accts.setdefault(a["id"], {"id": a["id"], "name": a["name"], "token": tok, "token_var": name})
        except CFError as e:
            print(f"warning: {name}: {e}", file=sys.stderr)
    want = [w.lower() for w in os.environ.get("CF_ACCOUNTS", "").split(",") if w.strip()]
    return [a for a in accts.values() if not want or any(w in a["id"] or w in a["name"].lower() for w in want)]


def pick(accts, key):
    m = [a for a in accts if a["id"].startswith(key) or key.lower() in a["name"].lower()]
    if len(m) != 1:
        sys.exit(f"'{key}' matches {len(m)} accounts: {[a['name'] for a in m] or [a['name'] for a in accts]}")
    return m[0]


def billing_info(a):
    subs = rest(a["token"], f"accounts/{a['id']}/subscriptions")
    plans = sorted({s["rate_plan"]["id"] for s in subs if s.get("price") or "workers" in s["rate_plan"]["id"]})
    cyc = next((s for s in subs if s["rate_plan"]["id"] == "workers_paid"), None)
    try:
        inv = rest(a["token"], f"accounts/{a['id']}/billing/history?per_page=8", all_pages=False)
        inv = [{"date": i["occurred_at"][:10], "usd": i.get("amount")} for i in inv]
    except CFError:
        inv = []
    return {
        "plans": plans,
        "cycle_start": cyc and cyc.get("current_period_start"),
        "cycle_end": cyc and cyc.get("current_period_end"),
        "invoices": inv,
    }


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def months_back(t, n=1):
    y, m = divmod(t.year * 12 + t.month - 1 - n, 12)
    return t.replace(year=y, month=m + 1, day=min(t.day, 28))


RECENT_DAYS = 3
SHORT_RETENTION = {"containersUsageAdaptiveGroups", "containersMetricsAdaptiveGroups", "aiInferenceAdaptiveGroups",
                   "workflowsAdaptiveGroups", "workersBuildsBuildMinutesAdaptiveGroups",
                   "browserRenderingBrowserTimeUsageAdaptiveGroups"}


def collect(a, since, until, usage_only=False):
    tok, aid = a["token"], a["id"]
    raw = {"id": aid, "name": a["name"], "since": iso(since), "until": iso(until), "errors": []}

    jobs = []

    def safe(key, fn):
        jobs.append((key, fn))

    def run(job):
        key, fn = job
        try:
            raw[key] = fn()
        except Exception as e:  # one missing dataset must not kill the run
            raw["errors"].append(f"{key}: {e}"[:300])
            raw[key] = []

    def g(dataset, dims, sel):
        start = since
        oldest = datetime.now(UTC) - timedelta(days=31.9)
        if dataset in SHORT_RETENTION and since < oldest:
            start = oldest
            raw["errors"].append(f"{dataset}: Cloudflare keeps 32 days, counted from {iso(start)} only")
        return lambda: groups(tok, aid, start, until, dataset, dims, sel)

    if not usage_only:
        inventory(raw, safe, a)
    safe("workers", g("workersInvocationsAdaptive", "scriptName eventType dispatchNamespaceName",
                      "sum{requests cpuTimeUs subrequests errors startupCpuTimeUs}"))
    safe("pages", g("pagesFunctionsInvocationsAdaptiveGroups", "scriptName", "sum{requests}"))
    safe("do_inv", g("durableObjectsInvocationsAdaptiveGroups", "namespaceId type", "sum{requests errors}"))
    safe("do_per", g("durableObjectsPeriodicGroups", "namespaceId",
                     "sum{activeTime cpuTime duration rowsRead rowsWritten storageReadUnits storageWriteUnits "
                     "storageDeletes inboundWebsocketMsgCount outboundWebsocketMsgCount exceededCpuErrors "
                     "exceededMemoryErrors} max{activeWebsocketConnections}"))
    safe("do_sql", g("durableObjectsSqlStorageGroups", "namespaceId date", "max{storedBytes}"))
    safe("kv_ops", g("kvOperationsAdaptiveGroups", "namespaceId actionType", "sum{requests}"))
    safe("kv_sto", g("kvStorageAdaptiveGroups", "namespaceId date", "max{byteCount keyCount}"))
    safe("d1", g("d1AnalyticsAdaptiveGroups", "databaseId", "sum{rowsRead rowsWritten readQueries writeQueries}"))
    safe("r2_ops", g("r2OperationsAdaptiveGroups", "bucketName actionType", "sum{requests}"))
    safe("r2_sto", g("r2StorageAdaptiveGroups", "bucketName storageClass date", "max{payloadSize metadataSize objectCount}"))
    safe("ctr_use", g("containersUsageAdaptiveGroups", "applicationId", "sum{allocatedMemory allocatedDisk cpuTimeSec txBytes}"))
    safe("ctr_met", g("containersMetricsAdaptiveGroups", "applicationId", "sum{allocatedCpu cpuTimeSec containerUptime}"))
    safe("queues", g("queueMessageOperationsAdaptiveGroups", "queueId", "sum{billableOperations}"))
    safe("ai", g("aiInferenceAdaptiveGroups", "date modelId", "sum{totalNeurons}"))
    safe("workflows", g("workflowsAdaptiveGroups", "workflowName", "sum{stepCount cpuTime wallTime}"))
    safe("builds", g("workersBuildsBuildMinutesAdaptiveGroups", "date", "sum{buildMinutes}"))
    safe("browser", g("browserRenderingBrowserTimeUsageAdaptiveGroups", "date", "sum{totalSessionDurationMs}"))
    safe("logs", lambda: log_events(tok, aid, max(since, until - timedelta(days=7)), until))
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(run, jobs))
    return raw


def inventory(raw, safe, a):
    tok, aid = a["token"], a["id"]
    safe("billing", lambda: billing_info(a))
    safe("inv_scripts", lambda: [{"id": s["id"], "modified": s.get("modified_on", "")[:10]}
                                 for s in rest(tok, f"accounts/{aid}/workers/scripts")])
    safe("inv_do", lambda: [{"id": n["id"], "script": n.get("script"), "class": n.get("class")}
                            for n in rest(tok, f"accounts/{aid}/workers/durable_objects/namespaces?per_page=1000")])
    safe("inv_kv", lambda: [{"id": n["id"], "title": n["title"]}
                            for n in rest(tok, f"accounts/{aid}/storage/kv/namespaces?per_page=100")])
    safe("inv_d1", lambda: [{"id": d["uuid"], "name": d["name"], "bytes": d.get("file_size") or 0}
                            for d in rest(tok, f"accounts/{aid}/d1/database?per_page=100")])
    safe("inv_r2", lambda: [b["name"] for b in rest(tok, f"accounts/{aid}/r2/buckets?per_page=1000")["buckets"]])
    safe("inv_queues", lambda: [{"id": q["queue_id"], "name": q["queue_name"]}
                                for q in rest(tok, f"accounts/{aid}/queues")])
    safe("inv_containers", lambda: [
        {"id": c["id"], "name": c["name"], "instances": c.get("instances"), "max_instances": c.get("max_instances"),
         "vcpu": (c.get("configuration") or {}).get("vcpu"),
         "memory_mib": (c.get("configuration") or {}).get("memory_mib"),
         "do_ns": (c.get("durable_objects") or {}).get("namespace_id"), "created": (c.get("created_at") or "")[:10]}
        for c in rest(tok, f"accounts/{aid}/containers/applications")])
    safe("inv_domains", lambda: [{"name": d["name"], "expires": (d.get("expires_at") or "")[:10], "auto_renew": d.get("auto_renew")}
                                 for d in rest(tok, f"accounts/{aid}/registrar/domains")])



def log_events(tok, aid, since, until):
    """Workers Logs events per service (Observability keeps 7 days)."""
    body = {"queryId": "cfusage", "view": "calculations",
            "timeframe": {"from": int(since.timestamp() * 1000), "to": int(until.timestamp() * 1000)},
            "parameters": {"calculations": [{"operator": "count", "alias": "n"}],
                           "groupBys": [{"type": "string", "value": "$metadata.service"}], "limit": 1000}}
    d = http(tok, f"accounts/{aid}/workers/observability/telemetry/query", body)
    if not d.get("success"):
        raise CFError(d.get("errors"))
    days = (until - since).total_seconds() / 86400
    return [{"service": x["groups"][0]["value"], "events": x["value"], "days": days}
            for x in d["result"]["calculations"][0]["aggregates"]]


R2_A = {"ListBuckets", "PutBucket", "ListObjects", "PutObject", "CopyObject", "CompleteMultipartUpload",
        "CreateMultipartUpload", "LifecycleStorageTierTransition", "ListMultipartUploads", "UploadPart",
        "UploadPartCopy", "ListParts", "PutBucketEncryption", "PutBucketCors", "PutBucketLifecycleConfiguration"}
R2_B = {"HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption", "GetBucketLocation",
        "GetBucketCors", "GetBucketLifecycleConfiguration"}
R2_FREE = {"DeleteObject", "DeleteObjects", "DeleteBucket", "AbortMultipartUpload"}


def r2_class(action):
    if action in R2_FREE:
        return None
    return "r2_class_b" if action in R2_B else "r2_class_a"  # unknown ops counted as A (pricier, safer)


def overage_usd(metric, projected, cycle_days=30):
    """per_day allowances (Workers AI) are pooled over the billing cycle: 10k a day x the cycle's days."""
    p = PRICING[metric]
    if p["price"] is None:
        return 0.0
    included = p["included"] * (cycle_days if p.get("per_day") else 1)
    return max(0, projected - included) / p["per"] * p["price"]


def latest(rows, key, field):
    """Last daily value per key (storage is a level, not a sum)."""
    best = {}
    for r in rows:
        k = r[key] if isinstance(key, str) else tuple(r[x] for x in key)
        if k not in best or r["date"] > best[k]["date"]:
            best[k] = r
    return {k: field(r) for k, r in best.items()}


def analyze(raw, now=None):
    since, until = ts(raw["since"]), ts(raw["until"])
    bill = raw.get("billing") or {}
    days = (until - since).total_seconds() / 86400
    if raw.get("full_cycle"):
        cycle_days = days
    elif bill.get("cycle_start") and abs((ts(bill["cycle_start"]) - since).total_seconds()) < 3600:
        cycle_days = (ts(bill["cycle_end"]) - ts(bill["cycle_start"])).total_seconds() / 86400
    else:
        cycle_days = 30.44
    scale = cycle_days / max(days, 1e-6)

    do_name = {}
    dupes = {}
    for n in raw.get("inv_do", []):
        nm = f"{n['script']}/{n['class']}"
        dupes[nm] = dupes.get(nm, 0) + 1
        do_name[n["id"]] = nm
    for i, nm in do_name.items():
        if dupes[nm] > 1:
            do_name[i] = f"{nm}#{i[:6]}"
    kv_name = {n["id"]: n["title"] for n in raw.get("inv_kv", [])}
    d1_name = {d["id"]: d["name"] for d in raw.get("inv_d1", [])}
    q_name = {q["id"]: q["name"] for q in raw.get("inv_queues", [])}
    ctr = {c["id"]: c for c in raw.get("inv_containers", [])}
    wfp = "workers_for_platforms" in bill.get("plans", [])

    res = {}

    def add(kind, name, metric, v):
        r = res.setdefault(f"{kind}:{name}", {"kind": kind, "name": name})
        r[metric] = r.get(metric, 0) + (v or 0)

    for r in raw.get("workers", []):
        m = "wfp" if (r["dispatchNamespaceName"] and wfp) else "workers"
        s = r["scriptName"]
        add("worker", s, f"{m}_requests", r["requests"])
        add("worker", s, f"{m}_cpu_ms", r["cpuTimeUs"] / 1000)
        add("worker", s, "requests", r["requests"])
        add("worker", s, "cpu_ms", r["cpuTimeUs"] / 1000)
        add("worker", s, "errors", r["errors"])
        add("worker", s, "subrequests", r["subrequests"])
        add("worker", s, "startup_cpu_ms", r["startupCpuTimeUs"] / 1000)
        add("worker", s, f"ev_{r['eventType']}", r["requests"])
        add("worker", s, f"ev_{r['eventType']}_cpu_ms", r["cpuTimeUs"] / 1000)
    for r in raw.get("pages", []):
        add("pages", r["scriptName"], "workers_requests", r["requests"])
    for r in raw.get("do_inv", []):
        n = do_name.get(r["namespaceId"], r["namespaceId"])
        add("do", n, f"inv_{r['type']}", r["requests"])
        add("do", n, "invocations", r["requests"])
        add("do", n, "errors", r["errors"])
        if r["type"] != "hibernation":  # ws messages are billed 20:1 below
            add("do", n, "do_requests", r["requests"])
    for r in raw.get("do_per", []):
        n = do_name.get(r["namespaceId"], r["namespaceId"])
        add("do", n, "do_requests", r["inboundWebsocketMsgCount"] / 20)
        add("do", n, "do_gbs", r["duration"])
        add("do", n, "do_rows_read", r["rowsRead"])
        add("do", n, "do_rows_written", r["rowsWritten"])
        add("do", n, "do_kv_read_units", r["storageReadUnits"])
        add("do", n, "do_kv_write_units", r["storageWriteUnits"])
        add("do", n, "do_kv_deletes", r["storageDeletes"])
        add("do", n, "active_s", r["activeTime"] / 1e6)
        add("do", n, "cpu_ms", r["cpuTime"] / 1000)
        add("do", n, "ws_in", r["inboundWebsocketMsgCount"])
        add("do", n, "cpu_limit_errors", r["exceededCpuErrors"] + r["exceededMemoryErrors"])
        add("do", n, "max_ws", r["max_activeWebsocketConnections"])
    for k, v in latest(raw.get("do_sql", []), "namespaceId", lambda r: r["max_storedBytes"]).items():
        add("do", do_name.get(k, k), "do_storage_gb", v / 1e9)
    kv_map = {"read": "kv_reads", "write": "kv_writes", "delete": "kv_deletes", "list": "kv_lists"}
    for r in raw.get("kv_ops", []):
        add("kv", kv_name.get(r["namespaceId"], r["namespaceId"]), kv_map.get(r["actionType"], "kv_other"), r["requests"])
    for k, v in latest(raw.get("kv_sto", []), "namespaceId", lambda r: r["max_byteCount"]).items():
        k = k.replace("-", "")  # only this dataset has dashes in the id
        add("kv", kv_name.get(k, k), "kv_storage_gb", v / 1e9)
    for r in raw.get("d1", []):
        n = d1_name.get(r["databaseId"], r["databaseId"])
        add("d1", n, "d1_rows_read", r["rowsRead"])
        add("d1", n, "d1_rows_written", r["rowsWritten"])
        add("d1", n, "read_queries", r["readQueries"])
        add("d1", n, "write_queries", r["writeQueries"])
    for d in raw.get("inv_d1", []):
        add("d1", d["name"], "d1_storage_gb", d["bytes"] / 1e9)
    for r in raw.get("r2_ops", []):
        c = r2_class(r["actionType"])
        if c:
            add("r2", r["bucketName"], c, r["requests"])
    for (b, cls), v in latest(raw.get("r2_sto", []), ("bucketName", "storageClass"),
                              lambda r: (r["max_payloadSize"] + r["max_metadataSize"], r["max_objectCount"])).items():
        add("r2", b, "r2_ia_storage_gb" if "Infrequent" in (cls or "") else "r2_storage_gb", v[0] / 1e9)
        add("r2", b, "objects", v[1])
    for r in raw.get("ctr_use", []):
        n = ctr.get(r["applicationId"], {}).get("name", r["applicationId"])
        add("container", n, "containers_mem_gib_h", r["allocatedMemory"] / 2**30 / 3600)
        add("container", n, "containers_vcpu_min", r["cpuTimeSec"] / 60)
        add("container", n, "containers_disk_gb_h", r["allocatedDisk"] / 1e9 / 3600)
        add("container", n, "containers_egress_gb", r["txBytes"] / 1e9)
    for r in raw.get("ctr_met", []):
        n = ctr.get(r["applicationId"], {}).get("name", r["applicationId"])
        add("container", n, "alloc_vcpu_s", r["allocatedCpu"])
        add("container", n, "uptime_h", r["containerUptime"] / 3.6e6)  # ms
    for r in raw.get("queues", []):
        add("queue", q_name.get(r["queueId"], r["queueId"]), "queues_ops", r["billableOperations"])
    for r in raw.get("ai", []):
        add("ai", r["modelId"], "ai_neurons", r["totalNeurons"])
    for r in raw.get("workflows", []):
        add("workflow", r["workflowName"], "workflows_steps", r["stepCount"])
    for r in raw.get("builds", []):
        add("account", "builds", "builds_minutes", r["buildMinutes"])
    for r in raw.get("browser", []):
        add("account", "browser", "browser_hours", r["totalSessionDurationMs"] / 3.6e6)
    for r in raw.get("logs", []):
        add("worker", r["service"], "log_events_per_day", r["events"] / max(r["days"], 1e-6))

    metrics = []
    for m, p in PRICING.items():
        if p.get("needs") and p["needs"] not in bill.get("plans", []):
            continue
        rows = sorted((r for r in res.values() if r.get(m)), key=lambda r: -r[m])
        used = sum(r[m] for r in rows)
        if not used:
            continue
        proj = used if p.get("storage") else used * scale
        inc = p["included"] * (cycle_days if p.get("per_day") else 1) if p["included"] is not None else None
        metrics.append({
            "metric": m, "label": p["label"], "used": used, "projected": proj, "included": inc,
            "pct": used / inc * 100 if inc else None, "proj_pct": proj / inc * 100 if inc else None,
            "usd": overage_usd(m, proj, cycle_days),
            "top": [(r["name"], r[m] / used * 100) for r in rows[:3]],
        })
    metrics.sort(key=lambda x: -(x["proj_pct"] or 0))
    return {"id": raw["id"], "name": raw["name"], "since": raw["since"], "until": raw["until"],
            "days": days, "cycle_days": cycle_days, "billing": bill, "errors": raw.get("errors", []),
            "metrics": metrics, "resources": res, "flags": flags(res, days, scale), "stale": stale(raw, res),
            "domains": raw.get("inv_domains", [])}


# thresholds are coarse, they only point at where to look

def flags(res, days, scale):
    """Totals are normalized to a month (x scale) so a 3-day window and a 30-day window use the same bar."""
    out = []

    def f(sev, rule, r, msg):
        out.append({"sev": sev, "rule": rule, "kind": r["kind"], "name": r["name"], "msg": msg})

    inc = {m: p["included"] for m, p in PRICING.items()}
    for r in res.values():
        k = r["kind"]
        mo = lambda key: r.get(key, 0) * scale
        req = r.get("requests", 0)
        if k == "worker" and req:
            cpu = r.get("cpu_ms", 0)
            if cpu / req > 50 and mo("cpu_ms") > 0.01 * inc["workers_cpu_ms"]:
                f(2, "cpu_per_req", r, f"{cpu/req:.0f} ms CPU per request (~{fmt(mo('cpu_ms'))} ms/mo, {pct(mo('cpu_ms'), inc['workers_cpu_ms'])} of plan)")
            if req > 1000 / scale and r.get("errors", 0) / req > 0.05:
                f(2, "errors", r, f"{r['errors']/req:.0%} of invocations errored (~{fmt(mo('requests'))}/mo; error paths and retries still bill)")
            sched = r.get("ev_scheduled", 0) / days
            if sched > 100:
                f(1, "cron", r, f"cron runs {sched:.0f}x/day (~{fmt(mo('ev_scheduled_cpu_ms'))} ms CPU/mo): make sure it exits early when there is no work")
        if k == "worker" and r.get("log_events_per_day", 0) > 1_000_000:
            f(2, "logs", r, f"{fmt(r['log_events_per_day'])} log events/day: drop noisy console.log or set head_sampling_rate")
        if k == "do":
            dreq = r.get("do_requests", 0)
            if mo("do_gbs") > 0.02 * inc["do_gbs"] and r.get("active_s", 0) / max(dreq, 1) > 30:
                f(3, "do_awake", r, f"objects awake {r['active_s']/max(dreq,1):.0f}s per request (~{fmt(mo('do_gbs'))} GB-s/mo, "
                                    f"{pct(mo('do_gbs'), inc['do_gbs'])} of plan): WebSocket hibernation, no open timers/fetches keeping it alive")
            rr = r.get("do_rows_read", 0)
            if mo("do_rows_read") > 0.01 * inc["do_rows_read"] and rr / max(dreq, 1) > 1000:
                f(3, "do_scan", r, f"{fmt(rr/max(dreq,1))} SQLite rows read per request (~{fmt(mo('do_rows_read'))}/mo): full scans, add indexes / LIMIT")
            rw = r.get("do_rows_written", 0)
            if mo("do_rows_written") > 0.02 * inc["do_rows_written"] and rw / max(dreq, 1) > 50:
                f(2, "do_writes", r, f"{fmt(rw/max(dreq,1))} rows written per request (~{fmt(mo('do_rows_written'))}/mo): indexes multiply writes; skip no-op writes")
            al = r.get("inv_alarm", 0)
            if mo("inv_alarm") > 10_000 and al > 0.5 * r.get("invocations", 0):
                f(2, "do_alarms", r, f"{fmt(al/days)} alarms/day ({al/max(r['invocations'],1):.0%} of invocations): alarm polling loop; stop rescheduling when idle")
        if k == "d1":
            rr, q = r.get("d1_rows_read", 0), r.get("read_queries", 0) + r.get("write_queries", 0)
            if mo("d1_rows_read") > 100_000_000 and rr / max(q, 1) > 1000:
                f(3, "d1_scan", r, f"{fmt(rr/max(q,1))} rows read per query (~{fmt(mo('d1_rows_read'))}/mo): full table scans, add indexes")
        if k == "kv" and mo("kv_writes") > 0.1 * inc["kv_writes"]:
            f(2, "kv_writes", r, f"~{fmt(mo('kv_writes'))} KV writes/mo ($5/M after 1M): KV is for read-heavy data")
        if k == "container":
            alloc, used = r.get("alloc_vcpu_s", 0), r.get("containers_vcpu_min", 0) * 60
            if mo("containers_mem_gib_h") > 0.1 * inc["containers_mem_gib_h"] and alloc and used / alloc < 0.10:
                f(3, "ctr_idle", r, f"uses {used/alloc:.1%} of provisioned CPU while billing ~{fmt(mo('containers_mem_gib_h'))} GiB-h memory/mo "
                                    f"({pct(mo('containers_mem_gib_h'), inc['containers_mem_gib_h'])} of plan): idle instances kept alive; lower sleepAfter / instance size")
        if k == "r2":
            if mo("r2_class_a") > 0.1 * inc["r2_class_a"]:
                f(2, "r2_a", r, f"~{fmt(mo('r2_class_a'))} Class A ops/mo (writes/lists): avoid list polling, batch uploads")
            if mo("r2_class_b") > 0.2 * inc["r2_class_b"]:
                f(1, "r2_b", r, f"~{fmt(mo('r2_class_b'))} Class B ops/mo (reads): put a cache in front of R2")
    return sorted(out, key=lambda x: -x["sev"])


def mark_recent(main, recent):
    """Tag each window flag with whether the last few days still trip it; add flags that are new."""
    now = {(f["rule"], f["kind"], f["name"]): f for f in recent["flags"]}
    for f in main["flags"]:
        f["now"] = "yes" if now.pop((f["rule"], f["kind"], f["name"]), None) else "stopped"
    for f in now.values():
        main["flags"].append({**f, "now": "new"})
    main["recent_days"] = recent["days"]


def stale(raw, res):
    """Deployed things with no traffic in the window: candidates to delete (cleanup, not cost)."""
    out = []
    since = ts(raw["since"])
    seen = {r["name"] for r in res.values() if r.get("requests") or r.get("log_events_per_day")}
    for s in raw.get("inv_scripts", []):
        if s["id"] not in seen and s["modified"] and s["modified"] < iso(since)[:10]:
            out.append(("worker", s["id"], f"0 requests, last deploy {s['modified']}"))
    for c in raw.get("inv_containers", []):
        r = res.get(f"container:{c['name']}", {})
        if not r.get("containers_mem_gib_h"):
            out.append(("container", c["name"], f"no runtime in window (max_instances={c['max_instances']}, created {c['created']})"))
    for b in raw.get("inv_r2", []):
        r = res.get(f"r2:{b}", {})
        if not r.get("r2_class_a") and not r.get("r2_class_b"):
            gb = r.get("r2_storage_gb", 0) + r.get("r2_ia_storage_gb", 0)
            out.append(("r2", b, f"no reads/writes in window, {gb:.2f} GB stored"))
    for d in raw.get("inv_d1", []):
        r = res.get(f"d1:{d['name']}", {})
        if not r.get("read_queries") and not r.get("write_queries"):
            out.append(("d1", d["name"], f"no queries in window, {d['bytes']/1e6:.1f} MB"))
    return out


def fmt(x):
    x = float(x or 0)
    for div, suf in ((1e9, "B"), (1e6, "M"), (1e3, "k")):
        if abs(x) >= div:
            return f"{x/div:.1f}{suf}"
    return f"{x:.1f}" if x and abs(x) < 10 and x != int(x) else f"{x:.0f}"


def pct(a, b):
    return f"{a/b*100:.0f}%" if b else "-"


def code_for(name):
    try:
        svc = json.loads(SERVICES.read_text())
    except (OSError, ValueError):
        return ""
    script = name.split("/")[0].split("#")[0]
    paths = svc.get(script) or []
    return f" `{paths[0]}`" if paths else ""


def render(analyses, prev=None):
    now = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    L = [f"# Cloudflare usage report, {now}", ""]
    total = sum(m["usd"] for a in analyses for m in a["metrics"])
    L += [f"Projected usage charges on top of base plans, all accounts: **${total:.2f}** this cycle.", ""]
    L += ["| Account | Window | Plans | Proj. overage | Last invoices |", "|---|---|---|---|---|"]
    for a in analyses:
        inv = ", ".join(f"{i['date'][5:]} ${i['usd']}" for i in a["billing"].get("invoices", [])[:4] if i["usd"])
        L.append(f"| {a['name']} | {a['since'][:10]} to {a['until'][:10]} ({a['days']:.0f}/{a['cycle_days']:.0f} d) | "
                 f"{', '.join(a['billing'].get('plans', []))} | ${sum(m['usd'] for m in a['metrics']):.2f} | {inv} |")
    L.append("")

    hot = sorted(((a, m) for a in analyses for m in a["metrics"] if (m["proj_pct"] or 0) >= 25), key=lambda x: -x[1]["proj_pct"])
    L += ["## Allowances under pressure (projected ≥ 25% of included)", ""]
    if hot:
        L += ["| Account | Metric | Used | Projected | Included | Proj. % | $ | Top consumers |", "|---|---|---|---|---|---|---|---|"]
        for a, m in hot:
            L.append(row_metric(a["name"], m))
    else:
        L.append("Nothing above 25%.")
    L.append("")

    sev = {3: "HIGH", 2: "MED", 1: "LOW"}
    status = {"yes": "**still happening**", "new": "**NEW, last days only**", "stopped": "stopped in the last days", None: ""}
    L += ["## Waste flags", "",
          f"Heuristics, not proof: each names where to look. HIGH = likely money, MED = worth a look, LOW = hygiene. "
          f"Each is re-checked on the last {RECENT_DAYS} days.", ""]
    allf = sorted(((a, f) for a in analyses for f in a["flags"]), key=lambda x: (x[1].get("now") == "stopped", -x[1]["sev"]))
    for a, fl in allf:
        L.append(f"- **{sev[fl['sev']]}** {a['name'].split('@')[0]} - {fl['kind']} `{fl['name']}`{code_for(fl['name'])}: "
                 f"{fl['msg']} - {status[fl.get('now')]}")
    L.append("")

    if prev:
        L += trend(analyses, prev)

    for a in analyses:
        L += account_section(a)
    return "\n".join(L) + "\n"


def row_metric(acct, m):
    top = ", ".join(f"{n} {p:.0f}%" for n, p in m["top"])
    inc = fmt(m["included"]) if m["included"] is not None else "-"
    pp = f"{m['proj_pct']:.0f}%" if m["proj_pct"] is not None else "-"
    return f"| {acct.split('@')[0]} | {m['label']} | {fmt(m['used'])} | {fmt(m['projected'])} | {inc} | {pp} | {m['usd']:.2f} | {top} |"


def trend(analyses, prev):
    """Daily-rate change per metric vs the previous saved run."""
    old = {(a["id"], m["metric"]): m["used"] / max(a["days"], 1e-6) for a in prev for m in a["metrics"]}
    rows = []
    for a in analyses:
        for m in a["metrics"]:
            if PRICING[m["metric"]].get("storage"):
                continue
            o = old.get((a["id"], m["metric"]))
            n = m["used"] / max(a["days"], 1e-6)
            if o and (m["proj_pct"] or 0) >= 5 and (n / o > 1.5 or n / o < 0.5):
                rows.append(f"| {a['name'].split('@')[0]} | {m['label']} | {fmt(o)}/day | {fmt(n)}/day | {n/o:.1f}x |")
    if not rows:
        return ["## Change since last run", "", "No metric moved more than 1.5x (for metrics ≥ 5% of plan).", ""]
    return ["## Change since last run", "", "| Account | Metric | Before | Now | x |", "|---|---|---|---|---|", *rows, ""]


def account_section(a):
    r = a["resources"]
    L = [f"## {a['name']}", "", f"`{a['id']}` - window {a['since'][:16]} to {a['until'][:16]}", ""]
    if a["errors"]:
        L += ["Collection errors: " + "; ".join(f"`{e[:120]}`" for e in a["errors"]), ""]
    L += ["### All metrics", "", "| Account | Metric | Used | Projected | Included | Proj. % | $ | Top consumers |",
          "|---|---|---|---|---|---|---|---|", *(row_metric(a["name"], m) for m in a["metrics"]), ""]

    def table(title, kind, cols, key, n=15):
        rows = sorted((x for x in r.values() if x["kind"] == kind and x.get(key)), key=lambda x: -x[key])[:n]
        if not rows:
            return []
        out = [f"### {title}", "", "| Name | " + " | ".join(c[0] for c in cols) + " |", "|---" * (len(cols) + 1) + "|"]
        for x in rows:
            out.append(f"| `{x['name']}` | " + " | ".join(c[1](x) for c in cols) + " |")
        return out + [""]

    L += table("Workers (by CPU)", "worker", [
        ("Requests", lambda x: fmt(x.get("requests"))),
        ("CPU ms", lambda x: fmt(x.get("cpu_ms"))),
        ("ms/req", lambda x: f"{x.get('cpu_ms', 0)/max(x.get('requests', 0), 1):.1f}"),
        ("Errors", lambda x: pct(x.get("errors", 0), x.get("requests", 0))),
        ("Cron/day", lambda x: fmt(x.get("ev_scheduled", 0) / max(a["days"], 1e-6))),
        ("Subreq", lambda x: fmt(x.get("subrequests"))),
        ("Log ev/day", lambda x: fmt(x.get("log_events_per_day"))),
        ("Code", lambda x: code_for(x["name"]).strip())], "cpu_ms")
    L += table("Durable Objects (by duration)", "do", [
        ("Billable req", lambda x: fmt(x.get("do_requests"))),
        ("Alarms", lambda x: fmt(x.get("inv_alarm"))),
        ("WS msgs in", lambda x: fmt(x.get("ws_in"))),
        ("GB-s", lambda x: fmt(x.get("do_gbs"))),
        ("Awake s/req", lambda x: f"{x.get('active_s', 0)/max(x.get('do_requests', 0), 1):.1f}"),
        ("Rows read", lambda x: fmt(x.get("do_rows_read"))),
        ("Rows written", lambda x: fmt(x.get("do_rows_written"))),
        ("Stored GB", lambda x: f"{x.get('do_storage_gb', 0):.3f}")], "do_gbs")
    L += table("Containers (by memory GiB-h)", "container", [
        ("Mem GiB-h", lambda x: fmt(x.get("containers_mem_gib_h"))),
        ("vCPU-min used", lambda x: fmt(x.get("containers_vcpu_min"))),
        ("CPU used/provisioned", lambda x: pct(x.get("containers_vcpu_min", 0) * 60, x.get("alloc_vcpu_s", 0))),
        ("Uptime h", lambda x: fmt(x.get("uptime_h"))),
        ("Disk GB-h", lambda x: fmt(x.get("containers_disk_gb_h"))),
        ("Egress GB", lambda x: f"{x.get('containers_egress_gb', 0):.2f}")], "containers_mem_gib_h")
    L += table("D1 (by rows read)", "d1", [
        ("Rows read", lambda x: fmt(x.get("d1_rows_read"))),
        ("Rows written", lambda x: fmt(x.get("d1_rows_written"))),
        ("Queries", lambda x: fmt(x.get("read_queries", 0) + x.get("write_queries", 0))),
        ("Rows/query", lambda x: fmt(x.get("d1_rows_read", 0) / max(x.get("read_queries", 0) + x.get("write_queries", 0), 1))),
        ("Size GB", lambda x: f"{x.get('d1_storage_gb', 0):.3f}")], "d1_rows_read")
    L += table("R2 (by storage)", "r2", [
        ("Std GB", lambda x: f"{x.get('r2_storage_gb', 0):.2f}"),
        ("IA GB", lambda x: f"{x.get('r2_ia_storage_gb', 0):.2f}"),
        ("Objects", lambda x: fmt(x.get("objects"))),
        ("Class A", lambda x: fmt(x.get("r2_class_a"))),
        ("Class B", lambda x: fmt(x.get("r2_class_b")))], "r2_storage_gb")
    L += table("KV", "kv", [
        ("Reads", lambda x: fmt(x.get("kv_reads"))), ("Writes", lambda x: fmt(x.get("kv_writes"))),
        ("Lists", lambda x: fmt(x.get("kv_lists"))), ("GB", lambda x: f"{x.get('kv_storage_gb', 0):.3f}")], "kv_reads")

    soon = (ts(a["until"]) + timedelta(days=60)).strftime("%Y-%m-%d")
    doms = sorted(a.get("domains", []), key=lambda d: d["expires"])
    if doms:
        due = [f"`{d['name']}` {d['expires']}{'' if d['auto_renew'] else ' (no auto-renew)'}" for d in doms if d["expires"] <= soon]
        L += [f"### Domains ({len(doms)} registered)", "",
              ("Renewing in the next 60 days: " + ", ".join(due)) if due else "None renew in the next 60 days.", ""]

    st = a["stale"]
    if st:
        L += [f"### Idle resources ({len(st)})", "", "No traffic in this window. Delete if nobody needs them.", ""]
        for kind in ("worker", "container", "r2", "d1"):
            items = [f"`{n}` ({why})" for k, n, why in st if k == kind]
            if items:
                L.append(f"- **{kind}** ({len(items)}): " + ", ".join(items))
        L.append("")
    return L


def cmd_accounts(args):
    for a in discover():
        b = billing_info(a)
        print(f"{a['name']}  {a['id']}  via {a['token_var']}")
        print(f"   plans: {', '.join(b['plans'])}")
        print(f"   cycle: {b['cycle_start']} to {b['cycle_end']}")
        print(f"   invoices: {', '.join(f'{i['date']} ${i['usd']}' for i in b['invoices'] if i['usd'])}")


def window(a, args, now):
    if args.days:
        return now - timedelta(days=args.days), now
    b = billing_info(a)
    if not b["cycle_start"]:
        return now - timedelta(days=30), now
    start = ts(b["cycle_start"])
    if args.previous:
        return months_back(start), start
    return start, now


def cmd_run(args):
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    suffix = f"-{args.days}d" if args.days else "-prev" if args.previous else ""
    out = HERE / "reports" / (now.strftime("%Y-%m-%d") + suffix)
    out.mkdir(parents=True, exist_ok=True)
    raws = []
    for a in discover():
        since, until = window(a, args, now)
        print(f"collecting {a['name']} {iso(since)} to {iso(until)}", file=sys.stderr)
        raw = collect(a, since, until)
        raw["full_cycle"] = bool(args.previous)
        raw["recent"] = collect(a, until - timedelta(days=RECENT_DAYS), until, usage_only=True)
        raws.append(raw)
    (out / "usage.json").write_text(json.dumps(raws, indent=1))
    write_report(out)


def previous_analysis(out):
    same_kind = lambda n: n[10:] == out.name[10:] and n[:10] < out.name[:10]  # "<date><suffix>"
    olds = sorted(p for p in (HERE / "reports").glob("*/analysis.json") if same_kind(p.parent.name))
    return json.loads(olds[-1].read_text()) if olds else None


def write_report(out):
    raws = json.loads((out / "usage.json").read_text())
    analyses = []
    for r in raws:
        an = analyze(r)
        if r.get("recent"):
            ctx = {k: v for k, v in r.items() if k.startswith("inv_") or k == "billing"}
            mark_recent(an, analyze({**ctx, **r["recent"]}))
        analyses.append(an)
    (out / "analysis.json").write_text(json.dumps(analyses, indent=1, default=list))
    (out / "report.md").write_text(render(analyses, previous_analysis(out)))
    print(out / "report.md")


DRILL = {
    "worker": ("workersInvocationsAdaptive", "scriptName", "sum{requests cpuTimeUs errors subrequests}"),
    "do": ("durableObjectsPeriodicGroups", "namespaceId", "sum{activeTime cpuTime duration rowsRead rowsWritten inboundWebsocketMsgCount}"),
    "do-inv": ("durableObjectsInvocationsAdaptiveGroups", "namespaceId", "sum{requests errors wallTime}"),
    "d1": ("d1AnalyticsAdaptiveGroups", "databaseId", "sum{rowsRead rowsWritten readQueries writeQueries}"),
    "r2": ("r2OperationsAdaptiveGroups", "bucketName", "sum{requests}"),
    "kv": ("kvOperationsAdaptiveGroups", "namespaceId", "sum{requests}"),
    "container": ("containersUsageAdaptiveGroups", "applicationId", "sum{allocatedMemory cpuTimeSec allocatedDisk}"),
}


def resolve(a, kind, ident):
    """Accept names as well as ids: 'script/Class' for DOs, db name, KV title, container app name."""
    tok, aid = a["token"], a["id"]
    if kind in ("do", "do-inv") and "/" in ident:
        s, c = ident.split("/", 1)
        ids = [n["id"] for n in rest(tok, f"accounts/{aid}/workers/durable_objects/namespaces?per_page=1000")
               if n.get("script") == s and n.get("class") == c.split("#")[0] and n["id"].startswith(c.partition("#")[2])]
        return ids or sys.exit(f"no DO namespace {ident}")
    if kind == "d1":
        return [d["uuid"] for d in rest(tok, f"accounts/{aid}/d1/database?per_page=100") if ident in (d["name"], d["uuid"])] or [ident]
    if kind == "kv":
        return [n["id"] for n in rest(tok, f"accounts/{aid}/storage/kv/namespaces?per_page=100") if ident in (n["title"], n["id"])] or [ident]
    if kind == "container":
        return [c["id"] for c in rest(tok, f"accounts/{aid}/containers/applications") if ident in (c["name"], c["id"])] or [ident]
    return [ident]


def cmd_drill(args):
    a = pick(discover(), args.account)
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    dataset, field, sel = DRILL[args.kind]
    ids = resolve(a, args.kind, args.id)
    filt = f",{field}_in:{json.dumps(ids)}"
    rows = groups(a["token"], a["id"], now - timedelta(days=args.days), now, dataset, args.by, sel, filt)
    dims = args.by.split()
    sums = [k for k in rows[0] if k not in dims] if rows else []
    rows.sort(key=(lambda r: [str(r[d]) for d in dims]) if "date" in dims or "datetimeHour" in dims
              else (lambda r: -float(r[sums[0]] or 0)))
    print("\t".join(dims + sums))
    for r in rows[: args.limit]:
        print("\t".join([str(r[d]) for d in dims] + [fmt(r[s]) for s in sums]))


def cmd_gql(args):
    a = pick(discover(), args.account)
    now = datetime.now(UTC).replace(second=0, microsecond=0)
    print(json.dumps(gql(a["token"], a["id"], args.selection, now - timedelta(days=args.days), now), indent=1))


def cmd_code(args):
    """Map each deployed Worker to wrangler configs that declare its name (or <name>-<env>)."""
    roots = [Path(os.path.expanduser(d)) for d in (args.dirs or ["."])]
    skip = {"node_modules", ".git", ".wrangler", "dist", ".delta", "tmp", ".next", "build"}
    configs = []
    for root in roots:
        for dirpath, dirnames, files in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in skip]
            if dirpath.count(os.sep) - str(root).count(os.sep) > 6:
                dirnames[:] = []
            for fn in files:
                if fn in ("wrangler.toml", "wrangler.json", "wrangler.jsonc"):
                    p = Path(dirpath) / fn
                    configs.append((p, p.read_text(errors="replace")))
    names = {}
    for a in discover():
        for s in rest(a["token"], f"accounts/{a['id']}/workers/scripts"):
            names[s["id"]] = []
    for script in names:
        for p, text in configs:
            declared = set(re.findall(r'"?name"?\s*[:=]\s*"([^"]+)"', text))
            env_keys = set(re.findall(r'\[env\.([\w-]+)\]|"([\w-]+)"\s*:\s*\{', text))
            env_keys = {x for pair in env_keys for x in pair if x}
            if script in declared or any(script == f"{n}-{e}" for n in declared for e in env_keys):
                names[script].append(str(p.parent).replace(str(Path.home()), "~"))
        names[script].sort(key=lambda p: (not main_checkout(p), p.count("/"), len(p)))
    SERVICES.write_text(json.dumps(dict(sorted(names.items())), indent=1) + "\n")
    missing = [s for s, p in names.items() if not p]
    print(f"{SERVICES}: {len(names) - len(missing)}/{len(names)} workers mapped")
    if missing:
        print("no local code found for: " + ", ".join(sorted(missing)))


def main_checkout(path):
    """True when the config lives in a repo's main checkout (.git dir), not a worktree (.git file)."""
    p = Path(os.path.expanduser(path))
    for d in (p, *p.parents):
        if (d / ".git").exists():
            return (d / ".git").is_dir()
    return False


def cmd_report(args):
    write_report(Path(args.dir).resolve())


def cmd_selftest(_):
    assert r2_class("GetObject") == "r2_class_b" and r2_class("PutObject") == "r2_class_a"
    assert r2_class("DeleteObject") is None and r2_class("SomethingNew") == "r2_class_a"
    assert overage_usd("workers_requests", 9e6) == 0
    assert abs(overage_usd("workers_requests", 12e6) - 0.60) < 1e-9
    assert abs(overage_usd("do_gbs", 1_400_000) - 12.50) < 1e-9
    assert overage_usd("ai_neurons", 40_000, 30) == 0  # pooled: one heavy day bills nothing
    assert abs(overage_usd("ai_neurons", 400_000, 30) - 1.10) < 1e-9
    assert fmt(1_234_567) == "1.2M" and fmt(0) == "0" and fmt(2.5) == "2.5"
    assert months_back(datetime(2026, 1, 24, tzinfo=UTC)) == datetime(2025, 12, 24, tzinfo=UTC)
    raw = {"id": "x", "name": "t", "since": "2026-12-01T00:00:00Z", "until": "2026-12-16T00:00:00Z",
           "billing": {"plans": ["workers_paid"], "cycle_start": "2026-12-01T00:00:00Z", "cycle_end": "2026-12-31T00:00:00Z"},
           "workers": [{"scriptName": "api", "eventType": "fetch", "dispatchNamespaceName": "", "requests": 6e6,
                        "cpuTimeUs": 1e9, "subrequests": 0, "errors": 0, "startupCpuTimeUs": 0}],
           "do_per": [{"namespaceId": "n1", "duration": 300_000, "activeTime": 1e12, "cpuTime": 0, "rowsRead": 0,
                       "rowsWritten": 0, "storageReadUnits": 0, "storageWriteUnits": 0, "storageDeletes": 0,
                       "inboundWebsocketMsgCount": 200, "exceededCpuErrors": 0, "exceededMemoryErrors": 0,
                       "max_activeWebsocketConnections": 1}],
           "inv_do": [{"id": "n1", "script": "api", "class": "Room"}]}
    an = analyze(raw)
    m = {x["metric"]: x for x in an["metrics"]}
    assert abs(m["workers_requests"]["projected"] - 12e6) < 1, m["workers_requests"]  # 15 of 30 days -> x2
    assert abs(m["workers_requests"]["usd"] - 0.60) < 1e-6
    assert m["do_requests"]["used"] == 10  # 200 ws msgs at 20:1
    assert any(f["kind"] == "do" and "awake" in f["msg"] for f in an["flags"])
    print("selftest ok")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("accounts").set_defaults(fn=cmd_accounts)
    r = sub.add_parser("run", help="collect usage and write reports/<date>/report.md")
    r.add_argument("--days", type=int, help="rolling window instead of the current billing cycle (max 32)")
    r.add_argument("--previous", action="store_true", help="previous full billing cycle")
    r.set_defaults(fn=cmd_run)
    r = sub.add_parser("report", help="re-render report.md from a saved reports/<date>/usage.json")
    r.add_argument("dir")
    r.set_defaults(fn=cmd_report)
    r = sub.add_parser("drill", help="break one resource down by day / object / type")
    r.add_argument("account", help="account id or part of its name")
    r.add_argument("kind", choices=DRILL)
    r.add_argument("id", help="script name, 'script/Class' for DOs, D1 name, bucket, KV title, container app")
    r.add_argument("--days", type=int, default=30)
    r.add_argument("--by", default="date", help="dimensions, e.g. 'date', 'objectId', 'date type', 'datetimeHour'")
    r.add_argument("--limit", type=int, default=60)
    r.set_defaults(fn=cmd_drill)
    r = sub.add_parser("gql", help="raw GraphQL selection inside viewer.accounts; $a $s $u are bound")
    r.add_argument("account")
    r.add_argument("selection")
    r.add_argument("--days", type=int, default=7)
    r.set_defaults(fn=cmd_gql)
    r = sub.add_parser("code", help="map deployed Workers to local wrangler configs -> services.json")
    r.add_argument("dirs", nargs="*")
    r.set_defaults(fn=cmd_code)
    sub.add_parser("selftest").set_defaults(fn=cmd_selftest)
    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
