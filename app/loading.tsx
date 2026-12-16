export default function Loading() {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading your workspace…</span>
      <i className="line" />
      <i className="cards"><i /><i /><i /></i>
      <i className="block" />
    </div>
  );
}
