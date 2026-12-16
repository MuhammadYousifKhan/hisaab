// How money moves through Hisaab: four channels into one matched ledger, then to the bank. The moving dots follow
// the same paths as the lines; they stop for anyone who has asked for less motion.
const CHANNELS = [['JazzCash', 34], ['Easypaisa', 104], ['Raast', 174], ['Cash agent', 244]] as const;
const inbound = (y: number) => `M132 ${y} C 190 ${y}, 190 139, 232 139`;
const OUTBOUND = 'M348 139 L 396 139';

export default function FlowDiagram() {
  return (
    <svg className="flow" viewBox="0 0 520 278" role="img" aria-label="Payments from JazzCash, Easypaisa, Raast and cash agents are each matched in the Hisaab ledger and then tied to a bank deposit.">
      {CHANNELS.map(([name, y]) => <path key={name} className="link" d={inbound(y)} />)}
      <path className="link" d={OUTBOUND} />
      {CHANNELS.map(([name, y], k) => (
        <g key={name}>
          <rect className="node" x="12" y={y - 21} width="120" height="42" rx="12" />
          <text x="72" y={y + 4} textAnchor="middle">{name}</text>
          <circle className="coin" r="4.5" style={{ offsetPath: `path('${inbound(y)}')`, animationDelay: k * 0.75 + 's' }} />
        </g>
      ))}
      <rect className="pulse" x="232" y="102" width="116" height="74" rx="16" />
      <rect className="node hub" x="232" y="102" width="116" height="74" rx="16" />
      <text x="290" y="134" textAnchor="middle">Hisaab</text>
      <text className="sub" x="290" y="154" textAnchor="middle">matched ledger</text>
      <circle className="coin out" r="4.5" style={{ offsetPath: `path('${OUTBOUND}')`, animationDuration: '1.6s' }} />
      <rect className="node bank" x="396" y="108" width="112" height="62" rx="14" />
      <text x="452" y="135" textAnchor="middle">Bank</text>
      <text className="sub" x="452" y="153" textAnchor="middle">deposit confirmed</text>
    </svg>
  );
}
