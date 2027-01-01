import { redirect } from 'next/navigation'

export const dynamic = 'force-dynamic'

// this host only serves the api, people belong on the site
export default function Home() {
  if (process.env.APP_URL) redirect(process.env.APP_URL)
  return 'PokerLab API'
}
