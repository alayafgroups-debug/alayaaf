import { useEffect, useState } from "react";
import { Search, ChevronLeft, CheckCircle, XCircle, Eye, Loader2, Filter, RotateCcw } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { hrRequestErrorText } from "@/lib/hrErrors";
import { readUserSession } from "@/lib/authSession";
import { isApprovalCancelDetailKey, requestCancelInfo } from "@/lib/approvalCancel";
import { matchesRequestNumber, requestNumberOf } from "@/lib/requestNumber";

type Props = { onBack: () => void };

type Request = {
  id: string;
  rawId: string;
  rawTable: "leave_requests" | "hr_requests";
  reqNumber: string;
  empName: string;
  type: string;
  status: string;
  date: string;
  details: string;
  signatureData: string;
  incoming: boolean;
  rawDetails: Record<string, unknown>;
  adminNote: string;
};

// طلبات المدير في البوابة: الوارد إليه (إجازات وطلبات) للقرار، والمرسل منه للمتابعة.
// اعتماد مسير الرواتب لا يتم من هنا (يتم من الطلبات الواردة في الموارد البشرية).
export default function ManagerRequestsPage({ onBack }: Props) {
  const { t, direction, formatDate } = useI18n();
  const [tab, setTab] = useState<"pending" | "incoming" | "sent">("pending");
  const [requests, setRequests] = useState<Request[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Request | null>(null);
  const [processing, setProcessing] = useState(false);
  // HR-24: إلغاء اعتماد إجازة أو طلب وافق عليه المدير، بسبب إلزامي
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelNote, setCancelNote] = useState("");

  useEffect(() => {
    load();
  }, [tab]);

  async function load() {
    setLoading(true);
    try {
      const { data: auth } = await supabase.auth.getUser();
      const me = auth.user?.id;
      if (!me) {
        setRequests([]);
        return;
      }
      const column = tab === "sent" ? "sender_auth_user_id" : "recipient_auth_user_id";
      const [leavesResult, requestsResult] = await Promise.all([
        supabase
          .from("leave_requests")
          // كل الأعمدة: رقم الطلب (HR-31) يظهر بعد تحديث قاعدة البيانات دون أن يتعطل قبله
          .select("*")
          .eq(column, me)
          .order("created_at", { ascending: false }),
        supabase
          .from("hr_requests")
          .select("*")
          .eq(column, me)
          .order("created_at", { ascending: false }),
      ]);
      if (leavesResult.error || requestsResult.error) throw leavesResult.error ?? requestsResult.error;

      const leaveRows: Request[] = (leavesResult.data ?? []).map((r: any) => ({
        id: `leave-${r.id}`,
        rawId: String(r.id),
        rawTable: "leave_requests",
        reqNumber: String(requestNumberOf(r) ?? String(r.id).slice(0, 8).toUpperCase()),
        empName: r.emp_name ?? "—",
        type: `${t("إجازة")} — ${r.leave_type ? t(String(r.leave_type)) : ""}`,
        status: normalizeStatus(r.status),
        date: r.created_at ?? "",
        details: `${r.days ? `${r.days} ${t("يوم")} ` : ""}${t("من")} ${r.start_date ?? ""} ${t("إلى")} ${r.end_date ?? ""}${r.notes ? ` — ${r.notes}` : ""}`,
        signatureData: r.signature_data ?? "",
        incoming: tab !== "sent",
        rawDetails: {},
        adminNote: String(r.admin_note ?? ""),
      }));

      const requestRows: Request[] = (requestsResult.data ?? [])
        .filter((r: any) => (r.details?.workflow ?? "") !== "payroll_approval")
        .map((r: any) => {
          const details = r.details && typeof r.details === "object" ? r.details as Record<string, unknown> : {};
          const shown = Object.entries(details)
            .filter(([key, value]) => !key.startsWith("reviewed_") && !key.startsWith("sender_") && !isApprovalCancelDetailKey(key) && value !== "" && value !== null && typeof value !== "object")
            .map(([key, value]) => `${key}: ${String(value)}`)
            .join(" — ");
          return {
            id: `request-${r.id}`,
            rawId: String(r.id),
            rawTable: "hr_requests" as const,
            reqNumber: String(requestNumberOf(r) ?? String(r.id).slice(0, 8).toUpperCase()),
            empName: r.emp_name ?? "—",
            type: r.request_type ? t(String(r.request_type)) : t("طلب"),
            status: normalizeStatus(r.status),
            date: r.created_at ?? "",
            details: [r.start_date ? `${t("من")} ${r.start_date}` : "", r.end_date ? `${t("إلى")} ${r.end_date}` : "", shown].filter(Boolean).join(" — ") || "—",
            signatureData: r.signature_data ?? "",
            incoming: tab !== "sent",
            rawDetails: details,
            adminNote: String(r.admin_note ?? ""),
          };
        });

      const all = [...leaveRows, ...requestRows].sort((a, b) => b.date.localeCompare(a.date));
      if (tab === "pending") setRequests(all.filter((r) => r.status === "معلق"));
      else if (tab === "incoming") setRequests(all.filter((r) => r.status !== "معلق"));
      else setRequests(all);
    } catch (error) {
      toast.error(hrRequestErrorText(error, t("تعذر تحميل الطلبات")));
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }

  function normalizeStatus(s: string) {
    if (!s) return "معلق";
    if (["معتمدة", "معتمد", "مقبول", "approved", "موافق"].includes(s)) return "موافق";
    if (["مرفوض", "مرفوضة", "rejected"].includes(s)) return "مرفوض";
    return "معلق";
  }

  async function decide(req: Request, decision: "موافق" | "مرفوض") {
    if (!req.incoming || processing) return;
    setProcessing(true);
    try {
      const reviewer = readUserSession();
      const status = req.rawTable === "leave_requests"
        ? (decision === "موافق" ? "معتمدة" : "مرفوضة")
        : decision;
      const update = req.rawTable === "hr_requests"
        ? {
            status,
            details: {
              ...req.rawDetails,
              review_decision: decision,
              reviewed_at: new Date().toISOString(),
              reviewed_by_name: reviewer?.name ?? "",
              reviewed_by_user_id: reviewer?.id ?? "",
            },
          }
        : { status };
      const { error } = await supabase.from(req.rawTable).update(update).eq("id", req.rawId).select("id").single();
      if (error) throw error;
      toast.success(t(decision === "موافق" ? "تمت الموافقة على الطلب" : "تم رفض الطلب"));
      setSelected(null);
      await load();
    } catch (error) {
      toast.error(hrRequestErrorText(error, t("تعذر حفظ القرار")));
    } finally {
      setProcessing(false);
    }
  }

  // إلغاء الاعتماد (للمستلم الذي اعتمد): يصير «مرفوض» بسبب إلزامي، ما لم يدخل في رواتب مجمّدة أو سُجّلت منه سلفة
  async function cancelApproval(req: Request) {
    if (!req.incoming || processing) return;
    const note = cancelNote.trim();
    if (!note) {
      toast.error(hrRequestErrorText(new Error("REQUEST_CANCEL_NOTE_REQUIRED")));
      return;
    }
    if (!window.confirm(`${t("إلغاء اعتماد الطلب؛ يصير «مرفوض» وتظهر لصاحبه ملاحظة الإلغاء")}\n${t("السبب")}: ${note}\n${t("متابعة؟")}`)) return;
    setProcessing(true);
    try {
      const { error } = await supabase.rpc("cancel_request_approval", {
        p_source: req.rawTable === "leave_requests" ? "leave" : "request",
        p_id: req.rawId,
        p_note: note,
      });
      if (error) throw error;
      toast.success(t("أُلغي الاعتماد"));
      setCancelOpen(false);
      setCancelNote("");
      setSelected(null);
      await load();
    } catch (error) {
      toast.error(hrRequestErrorText(error, t("تعذر إلغاء الاعتماد")));
    } finally {
      setProcessing(false);
    }
  }

  const openDetails = (req: Request) => {
    setCancelOpen(false);
    setCancelNote("");
    setSelected(req);
  };

  const handleApprove = (req: Request) => decide(req, "موافق");
  const handleReject = (req: Request) => decide(req, "مرفوض");

  const filtered = requests.filter(
    (r) => !search || r.empName.includes(search) || r.type.includes(search) || matchesRequestNumber(Number(r.reqNumber) || null, search),
  );

  const statusColor = (s: string) =>
    s === "موافق" ? "bg-green-100 text-green-700" : s === "مرفوض" ? "bg-red-100 text-red-700" : "bg-yellow-100 text-yellow-700";

  if (selected) {
    const isPending = selected.status === "معلق" && selected.incoming;
    const canCancel = selected.status === "موافق" && selected.incoming;
    const cancelInfo = requestCancelInfo(selected.rawDetails);
    return (
      <div className="flex flex-col h-full" dir={direction}>
        <div className="flex items-center gap-3 p-4 bg-white border-b sticky top-0 z-10">
          <button onClick={() => setSelected(null)} className="text-[#004e89]"><ChevronLeft className={`h-6 w-6 ${direction === "rtl" ? "rotate-180" : ""}`} /></button>
          <h2 className="font-bold text-lg text-gray-900">{t("تفاصيل الطلب")}</h2>
        </div>
        <div className="flex-1 overflow-y-auto p-4 pb-24 bg-gray-50">
          <div className="bg-white rounded-xl shadow-sm p-5 mb-4">
            <div className="flex justify-between items-start mb-4">
              <span className={`px-3 py-1 rounded-full text-xs font-medium ${statusColor(selected.status)}`}>{t(selected.status)}</span>
              <p className="text-gray-400 text-xs">#{selected.reqNumber}</p>
            </div>
            {[
              { label: "الاسم", value: selected.empName },
              { label: "نوع الطلب", value: selected.type },
              { label: "التاريخ", value: selected.date ? formatDate(selected.date, { dateStyle: "medium" }) : "" },
              { label: "التفاصيل", value: selected.details },
              ...(selected.adminNote ? [{ label: "ملاحظة الإدارة", value: selected.adminNote }] : []),
              ...(cancelInfo?.byName ? [{ label: "ألغى الاعتماد", value: `${cancelInfo.byName}${cancelInfo.at ? ` — ${formatDate(cancelInfo.at, { dateStyle: "medium" })}` : ""}` }] : []),
            ].map(({ label, value }) => (
              <div key={label} className="flex items-start justify-between py-3 border-b border-gray-100 last:border-0 gap-3">
                <span className="text-gray-500 text-sm flex-shrink-0">{t(label)}</span>
                <span className="text-gray-800 text-sm text-start">{value}</span>
              </div>
            ))}
            {selected.rawTable === "leave_requests" && (
              <div className="mt-4 border-t border-gray-100 pt-4">
                <p className="mb-2 text-sm text-gray-500">{t("توقيع الموظف")}</p>
                {selected.signatureData ? (
                  <img src={selected.signatureData} alt={`توقيع ${selected.empName}`} className="h-24 w-full rounded-lg border bg-white object-contain" />
                ) : (
                  <p className="rounded-lg bg-gray-50 p-3 text-center text-xs text-gray-400">{t("طلب قديم بلا توقيع إلكتروني")}</p>
                )}
              </div>
            )}
          </div>

          {isPending && (
            <div className="flex gap-3">
              <button onClick={() => handleReject(selected)} disabled={processing} className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-red-500 text-red-500 font-bold text-sm">
                {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-5 w-5" />} {t("رفض")}
              </button>
              <button onClick={() => handleApprove(selected)} disabled={processing} className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl bg-[#004e89] text-white font-bold text-sm">
                {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-5 w-5" />} {t("موافقة")}
              </button>
            </div>
          )}

          {canCancel && (
            <div className="rounded-xl bg-white p-4 shadow-sm">
              {!cancelOpen ? (
                <button onClick={() => setCancelOpen(true)} disabled={processing} className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-amber-500 py-3 text-sm font-bold text-amber-700">
                  <RotateCcw className="h-5 w-5" /> {t("إلغاء الاعتماد")}
                </button>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-amber-800">{t("يصير الطلب «مرفوض» بسبب الإلغاء، ما لم يدخل في رواتب معتمدة أو مرحّلة.")}</p>
                  <textarea
                    value={cancelNote}
                    onChange={(e) => setCancelNote(e.target.value)}
                    placeholder={t("سبب إلغاء الاعتماد (إلزامي)")}
                    rows={3}
                    className={`w-full resize-none rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#004e89] ${cancelNote.trim() ? "border-gray-200" : "border-red-300"}`}
                  />
                  <div className="flex gap-3">
                    <button onClick={() => { setCancelOpen(false); setCancelNote(""); }} disabled={processing} className="flex-1 rounded-xl border border-gray-300 py-3 text-sm font-bold text-gray-700">{t("تراجع")}</button>
                    <button onClick={() => void cancelApproval(selected)} disabled={processing || !cancelNote.trim()} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 py-3 text-sm font-bold text-white disabled:opacity-50">
                      {processing && <Loader2 className="h-4 w-4 animate-spin" />} {t("تأكيد إلغاء الاعتماد")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full" dir={direction}>
      <div className="bg-white border-b sticky top-0 z-10">
        <div className="flex items-center gap-3 p-4">
          <button onClick={onBack} className="text-[#004e89]"><ChevronLeft className={`h-6 w-6 ${direction === "rtl" ? "rotate-180" : ""}`} /></button>
          <h2 className="font-bold text-lg text-gray-900">{t("الطلبات")}</h2>
        </div>
        <div className="flex border-b">
          {[{ key: "pending", label: "معلقة" }, { key: "incoming", label: "الواردة" }, { key: "sent", label: "المرسلة" }].map(({ key, label }) => (
            <button key={key} onClick={() => setTab(key as any)} className={`flex-1 py-3 text-sm font-semibold border-b-2 transition ${tab === key ? "border-[#004e89] text-[#004e89]" : "border-transparent text-gray-500"}`}>{t(label)}</button>
          ))}
        </div>
        <div className="px-3 pb-3 pt-2 flex gap-2">
          <div className="flex-1 relative">
            <Search className="h-4 w-4 absolute start-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("بحث...")} className="w-full ps-9 pe-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#004e89]" />
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 pb-24 bg-gray-50">
        {loading ? (
          <div className="text-center py-12 text-gray-400">{t("جاري التحميل...")}</div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-12 text-gray-400">{t("لا توجد طلبات")}</div>
        ) : (
          filtered.map((req, i) => (
            <div key={req.id} className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 mb-3">
              <div className="flex justify-between items-center mb-2">
                <p className="text-gray-400 text-xs">{req.date ? formatDate(req.date, { dateStyle: "medium" }) : ""}</p>
                <p className="text-gray-500 text-xs">#{req.reqNumber}</p>
              </div>
              <div className="space-y-1 mb-3">
                <div className="flex justify-between text-sm"><span className="text-gray-500">{t("الاسم")}</span><span className="font-semibold">{req.empName}</span></div>
                <div className="flex justify-between text-sm"><span className="text-gray-500">{t("نوع الطلب")}</span><span>{req.type}</span></div>
                <div className="flex justify-center"><span className={`px-3 py-0.5 rounded-full text-xs font-medium ${statusColor(req.status)}`}>{t(req.status)}</span></div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => openDetails(req)} className="flex-1 flex items-center justify-center gap-1 py-2 rounded-lg border border-gray-200 text-gray-700 text-sm font-medium hover:bg-gray-50">
                  <Eye className="h-4 w-4" /> {t("عرض")}
                </button>
                {req.status === "معلق" && req.incoming && (
                  <button onClick={() => openDetails(req)} className="flex-1 flex items-center justify-center gap-1 py-2 rounded-lg border border-[#004e89] text-[#004e89] text-sm font-medium hover:bg-blue-50">
                    {t("معالجة")}
                  </button>
                )}
                {req.status === "موافق" && req.incoming && (
                  <button onClick={() => { setSelected(req); setCancelNote(""); setCancelOpen(true); }} className="flex-1 flex items-center justify-center gap-1 py-2 rounded-lg border border-amber-400 text-amber-700 text-sm font-medium hover:bg-amber-50">
                    <RotateCcw className="h-4 w-4" /> {t("إلغاء الاعتماد")}
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
