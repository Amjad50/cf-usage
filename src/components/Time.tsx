import { createContext, createSignal, onMount, useContext, type JSX } from 'solid-js'
import { dayIn, timeIn } from '~/lib/format'

// The server can't know it, so pages render in UTC and switch when they load. Never set on the server.
const [browserZone, setBrowserZone] = createSignal('UTC')
export { browserZone }

const Zone = createContext<() => string>(() => 'UTC')
export const useZone = () => useContext(Zone)

// `zone` is the one picked in Settings, empty for the browser's
export function ZoneProvider(props: { zone: string; children: JSX.Element }) {
  onMount(() => setBrowserZone(Intl.DateTimeFormat().resolvedOptions().timeZone))
  return <Zone.Provider value={() => props.zone || browserZone()}>{props.children}</Zone.Provider>
}

export function Time(props: { at: string; day?: boolean }) {
  const zone = useZone()
  return (
    <time
      datetime={props.at}
      title={new Date(props.at).toLocaleString('en', { dateStyle: 'full', timeStyle: 'long', timeZone: zone() })}
    >
      {(props.day ? dayIn : timeIn)(props.at, zone())}
    </time>
  )
}
