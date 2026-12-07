"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, FileDown, ChevronDown, Truck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Table, TD, TH, THead, TR } from "@/components/ui/table";
import { VirtualTBody } from "@/components/ui/virtual-tbody";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { api, useCompany } from "@/components/company-context";
import { formatINR, formatDate, DOCUMENT_TYPES, parseInvoiceNotes } from "@/lib/utils";
import { NoCompanySelected } from "@/components/empty-state";
import { PdfPreview } from "@/components/pdf-preview";

export default function SalesPage() {
  const { active } = useCompany();
  const router = useRouter();
  const [list, setList] = useState([]);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  // Print preview of one invoice PDF: { src, name } while open.
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    if (active?.id) api("/api/sales").then(setList).catch(() => setList([]));
  }, [active?.id]);

  const filtered = useMemo(() => list.filter((s) => {
    if (typeFilter !== "all" && (s.documentType || "Tax Invoice") !== typeFilter) return false;
    if (statusFilter !== "all" && s.status !== statusFilter) return false;
    return [s.invoiceNumber, s.status, s.documentType]
      .some((f) => (f || "").toLowerCase().includes(search.toLowerCase()));
  }), [list, search, typeFilter, statusFilter]);

  if (!active) return <NoCompanySelected />;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Sales documents</h1>
          <p className="text-sm text-muted-foreground">Tax invoices, proforma, purchase orders, delivery challans.</p>
        </div>
        <div className="relative">
          <Button onClick={() => setShowCreate((s) => !s)}>
            <Plus className="h-4 w-4" /> New <ChevronDown className="h-3.5 w-3.5" />
          </Button>
          {showCreate ? (
            <div className="absolute right-0 mt-2 w-64 bg-background border rounded-md shadow-lg p-1 z-30" onMouseLeave={() => setShowCreate(false)}>
              {DOCUMENT_TYPES.map((t) => (
                <Link
                  key={t.value}
                  href={`/sales/create-invoice?type=${encodeURIComponent(t.value)}`}
                  className="block px-3 py-2 text-sm rounded hover:bg-accent"
                  onClick={() => setShowCreate(false)}
                >
                  <div className="font-medium">{t.value}</div>
                  <div className="text-xs text-muted-foreground">{t.prefix}-… · {t.hasRates === false ? "no rates" : t.taxable ? "with GST" : "non-taxable"}</div>
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-3 flex-wrap">
          <CardTitle>All documents ({filtered.length})</CardTitle>
          <div className="flex gap-2">
            <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="max-w-[180px]">
              <option value="all">All types</option>
              {DOCUMENT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.value}</option>)}
            </Select>
            <Input placeholder="Search number, status…" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
          </div>
        </CardHeader>
        <CardContent>
          {filtered.length === 0 ? (
            <div className="text-sm text-muted-foreground p-4">No documents yet.</div>
          ) : (
            <Table>
              <THead><TR>
                <TH>Number</TH><TH>Type</TH><TH>Date</TH>
                <TH className="hidden md:table-cell text-right">Subtotal</TH>
                <TH className="hidden md:table-cell text-right">Tax</TH><TH className="text-right">Total</TH>
                <TH>Status</TH><TH /></TR></THead>
              <VirtualTBody items={filtered} colSpan={8}>
                {(s) => {
                  const tax = Number(s.cgst || 0) + Number(s.sgst || 0) + Number(s.igst || 0);
                  const noRates = s.documentType === "Purchase Order" || s.documentType === "Delivery Challan";
                  const noStatus = s.documentType === "Purchase Order" || s.documentType === "Delivery Challan";
                  const canChallan = !s.documentType || s.documentType === "Tax Invoice" || s.documentType === "Proforma Invoice" || s.documentType === "Purchase Order";
                  const meta = s.documentType === "Delivery Challan" ? parseInvoiceNotes(s.notes || "").metadata : null;
                  return (
                    <TR key={s.id} className="cursor-pointer hover:bg-muted/50 transition-colors">
                      <TD className="font-medium" onClick={() => router.push(`/sales/${s.id}`)}>
                        <div>{s.invoiceNumber}</div>
                        {meta?.sourceDocNumber ? (
                          <div className="text-[11px] text-muted-foreground font-normal">vs {meta.sourceDocNumber}</div>
                        ) : null}
                      </TD>
                      <TD onClick={() => router.push(`/sales/${s.id}`)}><Badge variant="outline">{s.documentType || "Tax Invoice"}</Badge></TD>
                      <TD onClick={() => router.push(`/sales/${s.id}`)}>{formatDate(s.invoiceDate)}</TD>
                      <TD className="hidden md:table-cell text-right" onClick={() => router.push(`/sales/${s.id}`)}>{noRates ? "—" : formatINR(s.subtotal)}</TD>
                      <TD className="hidden md:table-cell text-right" onClick={() => router.push(`/sales/${s.id}`)}>{noRates ? "—" : formatINR(tax)}</TD>
                      <TD className="text-right font-semibold" onClick={() => router.push(`/sales/${s.id}`)}>{noRates ? "—" : formatINR(s.total)}</TD>
                      <TD onClick={() => router.push(`/sales/${s.id}`)}>{noStatus ? <span className="text-muted-foreground">—</span> : <StatusBadge status={s.status} />}</TD>
                      <TD className="text-right">
                        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                          {canChallan && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="gap-1 px-2.5"
                              title="Make Delivery Challan from this document"
                              onClick={(e) => {
                                e.stopPropagation();
                                router.push(`/sales/create-invoice?type=${encodeURIComponent("Delivery Challan")}&challanFrom=${s.id}`);
                              }}
                            >
                              <Truck className="h-3.5 w-3.5" />
                              <span>Make Challan</span>
                            </Button>
                          )}
                          <Button size="sm" variant="outline" className="gap-1.5 px-3" title="Print preview; save the PDF where you choose"
                            onClick={(e) => { e.stopPropagation(); setPreview({ src: `/api/sales/${s.id}/pdf`, name: `${s.invoiceNumber || "invoice"}.pdf` }); }}>
                            <FileDown className="h-3.5 w-3.5" />
                            <span>Print / Save PDF</span>
                          </Button>
                        </div>
                      </TD>
                    </TR>
                  );
                }}
              </VirtualTBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <PdfPreview src={preview?.src} fileName={preview?.name} onClose={() => setPreview(null)} />
    </div>
  );
}
