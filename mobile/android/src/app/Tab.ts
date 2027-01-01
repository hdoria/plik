import { createContext, useContext } from 'react'

/** The tab a view is in, shown or not: what it waits for before it opens goes there (`Store.go`). undefined: in none. (LocalTab) */
export const LocalTab = createContext<number | undefined>(undefined)

export function useTab(): number | undefined {
  return useContext(LocalTab)
}
