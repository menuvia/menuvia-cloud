import { useEffect, useState } from 'react'

/**
 * Ora curentă (ms), reîmprospătată la fiecare minut (lotul C4b): paginile
 * oaspetelui reevaluează programul categoriilor fără reîncărcare — „Mic dejun”
 * dispare la 11:00 și pe un telefon lăsat deschis pe masă.
 */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}
