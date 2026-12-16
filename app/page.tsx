import type { Metadata } from 'next';
import BorrowerHome from '@/components/home/BorrowerHome';
import PublicHome from '@/components/home/PublicHome';
import StaffHome from '@/components/home/StaffHome';
import { getSession } from '@/lib/auth/viewer';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
// The layout's title template doesn't apply to its own segment's page, so Home spells out the full title.
export const metadata: Metadata = { title: { absolute: PAGE.home + ' · Hisaab' } };

export default async function Home() {
  const s = await getSession();
  if (s?.role === 'ops') return <StaffHome session={s} />;
  if (s?.role === 'borrower') return <BorrowerHome session={s} />;
  return <PublicHome />;
}
