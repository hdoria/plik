/** Which network the phone is on, as the system says it. The app sets how at its start (Platform.ts); unset, no one says. */
export const Network: {
  /** Hears a name for it as it changes, and null with none, until what it returns is called. */
  watch: (heard: (network: string | null) => void) => () => void
} = { watch: () => () => {} }
