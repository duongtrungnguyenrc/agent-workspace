import { Link } from "@tanstack/react-router";
import type { SddRef } from "@/lib/sdd-review";
export function Pin({ value }: { value: SddRef }) {
  const ticket = /^ticket-(\d+)-r(\d+)$/.exec(value.id);
  if (ticket) return <Link className="underline" to="/tickets/$ticketId" params={{ ticketId: ticket[1] }}>SDD-{ticket[1]} r{ticket[2]}</Link>;
  return <span className="font-mono text-xs">{value.id} r{value.revision}</span>;
}
