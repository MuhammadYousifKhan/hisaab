import Calculator from '@/components/loans/Calculator';
import PageHeader from '@/components/PageHeader';
import { pktNow } from '@/lib/engine/util';
import { listProducts } from '@/lib/loans/products';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
export const metadata = { title: PAGE.calculator };

export default async function CalculatorPage() {
  // Only what a borrower would be told anyway: the name and terms of products on offer.
  const products = (await listProducts()).filter(p => p.active).map(p => ({ ...p, createdBy: '' }));
  return (
    <div className="page">
      <PageHeader title={PAGE.calculator} icon="calculator" description="See every installment and the full cost of a loan before you commit." />
      <section className="panel"><Calculator today={pktNow().day} products={products} /></section>
    </div>
  );
}
