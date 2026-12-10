import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { hrRequestErrorText } from "@/lib/hrErrors";
import { riyadhMonth } from "@/lib/hrDates";
import { useI18n } from "@/i18n";

/**
 * امتيازات الموظف (HR-30، كتبويب «إمتيازات» في سمارت): جوائز أو مكافآت أو زيادة أو بدل انتداب أو تذاكر سفر أو تكاليف دراسة
 * (أو نوع من «أنواع الامتيازات المالية»)، بمبلغ يُضاف إلى استحقاقات كل شهر من شهر البداية إلى شهر الانتهاء
 * (شهر واحد لمرة واحدة، أو مستمر حتى يُنهى). يحسبه كشف الرواتب ضمن الاستحقاقات.
 * يسجّله ويعدّله ويحذفه مسؤول الرواتب، ولا أحد لنفسه؛ وشهر رواتب معتمد أو مرحّل أو داخل طلب اعتماد لا يتغير (قاعدة البيانات تفرض ذلك).
 */
type PrivilegeRow = {
  id: string;
  type: string;
  amount: number;
  startMonth: string;
  endMonth: string;
  notes: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
};
type Draft = { id: string; type: string; amount: string; startMonth: string; endMonth: string; continuing: boolean; notes: string };

// أنواع سمارت الافتراضية، وتُضاف إليها «أنواع الامتيازات المالية» المعرّفة في الإعدادات
const DEFAULT_TYPES = ["جوائز", "مكافآت", "زيادة", "بدل إنتداب", "تذاكر سفر", "تكاليف دراسة"];
const MAX_AMOUNT = 1000000;
const MISSING_TABLE_CODES = ["42P01", "PGRST205"];
const fieldClass = "w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm focus:border-blue-400 focus:outline-none";
const labelClass = "space-y-1 text-xs font-medium text-slate-600";
const isMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
/** الشهر السابق لـ YYYY-MM */
const previousMonthOf = (month: string) => {
  const [year, value] = month.split("-").map(Number);
  return value === 1 ? `${year - 1}-12` : `${year}-${String(value - 1).padStart(2, "0")}`;
};

export default function EmployeePrivilegesPanel({ employeeId, canManage, isOwn, active, onCountChange }: {
  employeeId: string;
  canManage: boolean;
  isOwn: boolean;
  active: boolean;
  onCountChange?: (count: number) => void;
}) {
  const { t, locale, direction, formatNumber } = useI18n();
  const [rows, setRows] = useState<PrivilegeRow[]>([]);
  const [types, setTypes] = useState<string[]>(DEFAULT_TYPES);
  // الاسم الإنجليزي لكل نوع معرّف في «أنواع الامتيازات المالية» (يُحفظ الاسم العربي)
  const [englishNames, setEnglishNames] = useState<Map<string, string>>(new Map());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const loadSeq = useRef(0);
  const currentMonth = riyadhMonth();
  const previousMonth = previousMonthOf(currentMonth);
  // اسم شهر الراتب بلغة الواجهة وأرقام إنجليزية وتقويم ميلادي (نوفمبر 2026)
  const monthName = (month: string) => (isMonth(month)
    ? new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`))
    : month);
  const money = (value: number) => `${formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${t("ر.س")}`;

  const load = async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const [privilegeResult, typeResult] = await Promise.all([
      supabase.from("hr_privileges").select("*").eq("employee_id", employeeId).order("start_month", { ascending: false }).order("id"),
      supabase.from("hr_config_items").select("name_ar, name_en, status").eq("config_type", "privilege"),
    ]);
    if (seq !== loadSeq.current) return;
    setLoading(false);
    if (privilegeResult.error) {
      const code = String((privilegeResult.error as { code?: string }).code ?? "");
      setUnavailable(MISSING_TABLE_CODES.includes(code));
      setRows([]);
      onCountChange?.(0);
      if (!MISSING_TABLE_CODES.includes(code)) setError(hrRequestErrorText(privilegeResult.error, t("تعذر تحميل الامتيازات")));
      return;
    }
    setUnavailable(false);
    const list = ((privilegeResult.data ?? []) as Record<string, unknown>[]).map((row) => ({
      id: String(row.id ?? ""),
      type: String(row.privilege_type ?? ""),
      amount: Number(row.amount) || 0,
      startMonth: String(row.start_month ?? ""),
      endMonth: String(row.end_month ?? ""),
      notes: String(row.notes ?? ""),
      createdBy: String(row.created_by_name ?? ""),
      updatedBy: String(row.updated_by_name ?? ""),
      createdAt: String(row.created_at ?? "").slice(0, 10),
    }));
    setRows(list);
    onCountChange?.(list.length);
    const configRows = (typeResult.data ?? []) as Record<string, unknown>[];
    const configured = configRows
      .filter((row) => !["غير فعال", "inactive", "موقوف"].includes(String(row.status ?? "").trim()))
      .map((row) => String(row.name_ar ?? "").trim())
      .filter(Boolean);
    setTypes([...new Set([...configured, ...DEFAULT_TYPES])]);
    setEnglishNames(new Map(configRows
      .map((row) => [String(row.name_ar ?? "").trim(), String(row.name_en ?? "").trim()] as [string, string])
      .filter(([arabic, english]) => arabic && english)));
  };

  useEffect(() => {
    setDraft(null); setError(""); setMessage("");
    void load();
  }, [employeeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const typeLabel = (type: string) => (locale === "en" ? englishNames.get(type) || t(type) : type);
  const status = (row: PrivilegeRow) => {
    if (row.endMonth && row.endMonth < currentMonth) return { label: "منتهٍ", className: "bg-slate-100 text-slate-600" };
    if (row.startMonth > currentMonth) return { label: "يبدأ لاحقًا", className: "bg-sky-50 text-sky-700" };
    return { label: "ساري", className: "bg-emerald-50 text-emerald-700" };
  };

  const openNew = () => {
    // لا شهر افتراضي (HR-32): رواتب الشهر تُعدّ غالبًا بعد انتهائه، فيُختار شهر الراتب صراحة (السابق أو الحالي أو غيرهما)
    setDraft({ id: "", type: "", amount: "", startMonth: "", endMonth: "", continuing: false, notes: "" });
    setError(""); setMessage("");
  };
  const openEdit = (row: PrivilegeRow) => {
    setDraft({ id: row.id, type: row.type, amount: String(row.amount), startMonth: row.startMonth, endMonth: row.endMonth || row.startMonth, continuing: !row.endMonth, notes: row.notes });
    setError(""); setMessage("");
  };
  // شهر الانتهاء يتبع شهر البداية ما دام مثله أو قبله (المكافأة لمرة واحدة)
  const changeStart = (value: string) => {
    if (!draft) return;
    const follow = !draft.endMonth || draft.endMonth === draft.startMonth || draft.endMonth < value;
    setDraft({ ...draft, startMonth: value, endMonth: follow ? value : draft.endMonth });
    // اختيار الشهر يُخفي تنبيه «اختر شهر الراتب» السابق
    if (isMonth(value)) setError((current) => (current === t("اختر شهر الراتب الذي يُضاف إليه الامتياز (شهر البداية)") ? "" : current));
  };

  const save = async () => {
    if (!draft || busy) return;
    const amount = Math.round(Number(draft.amount) * 100) / 100;
    if (!draft.type.trim() || draft.type.trim().length > 100) { setError(t("اختر نوع الامتياز")); return; }
    if (!(amount > 0) || amount > MAX_AMOUNT) { setError(t("أدخل قيمة امتياز أكبر من صفر")); return; }
    if (!isMonth(draft.startMonth)) { setError(t("اختر شهر الراتب الذي يُضاف إليه الامتياز (شهر البداية)")); return; }
    if (!draft.continuing && !isMonth(draft.endMonth)) { setError(t("اختر شهر الانتهاء، أو حدّد «مستمر»")); return; }
    if (!draft.continuing && draft.endMonth < draft.startMonth) { setError(t("شهر الانتهاء لا يسبق شهر البداية")); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const payload = {
        privilege_type: draft.type.trim(),
        amount,
        start_month: draft.startMonth,
        end_month: draft.continuing ? null : draft.endMonth,
        notes: draft.notes.trim() || null,
      };
      const result = draft.id
        ? await supabase.from("hr_privileges").update(payload).eq("id", draft.id).select("id")
        : await supabase.from("hr_privileges").insert({ ...payload, employee_id: employeeId }).select("id");
      if (result.error) throw result.error;
      if (!(result.data ?? []).length) throw new Error(t("لم يُحفظ شيء: لا تملك صلاحية الامتيازات"));
      setMessage(t(draft.id ? "حُفظ تعديل الامتياز" : "سُجّل الامتياز؛ يضيفه كشف الراتب لكل شهر في فترته"));
      setDraft(null);
      await load();
    } catch (saveError) {
      setError(hrRequestErrorText(saveError, t("تعذر حفظ الامتياز")));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row: PrivilegeRow) => {
    if (busy || !window.confirm(`${t("حذف الامتياز")} «${typeLabel(row.type)}»${direction === "rtl" ? "؟" : "?"}`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { data, error: deleteError } = await supabase.from("hr_privileges").delete().eq("id", row.id).select("id");
      if (deleteError) throw deleteError;
      setMessage((data ?? []).length ? t("حُذف الامتياز") : t("لم يُحذف شيء: لا تملك صلاحية الامتيازات"));
      await load();
    } catch (deleteError) {
      setError(hrRequestErrorText(deleteError, t("تعذر الحذف")));
    } finally {
      setBusy(false);
    }
  };

  const canEdit = canManage && !isOwn && !unavailable;
  const columns = canEdit ? 9 : 8;

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">{t("الامتياز (جوائز، مكافآت، زيادة، بدل انتداب، تذاكر سفر، تكاليف دراسة) مبلغ يُضاف إلى استحقاقات الموظف في كل شهر من شهر البداية إلى شهر الانتهاء: اجعلهما شهرًا واحدًا للمكافأة لمرة واحدة، أو «مستمر» حتى تُنهيه. يحسبه كشف الرواتب ضمن الاستحقاقات. ما صُرف في شهر رواتبه معتمدة لا يتغير ولا يُحذف؛ ولإيقاف امتياز مستمر عدّل شهر الانتهاء.")}</p>
      {unavailable && <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">{t("الامتيازات تحتاج تحديث قاعدة البيانات (HR-30)")}</p>}
      {error && <p className="rounded-md border border-rose-200 bg-rose-50 p-2 text-sm text-rose-700">{error}</p>}
      {message && <p className="rounded-md border border-emerald-200 bg-emerald-50 p-2 text-sm text-emerald-800">{message}</p>}
      {canEdit && active && !draft && (
        <button type="button" data-readonly-exempt onClick={openNew}
          className="flex items-center gap-1 rounded-md bg-[#004e89] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#003d6b]">
          <Plus className="h-4 w-4" />{t("إضافة امتياز")}
        </button>
      )}
      {canEdit && draft && (
        <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50/50 p-3">
          <h3 className="text-sm font-semibold text-slate-700">{t(draft.id ? "تعديل الامتياز" : "إضافة امتياز")}</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className={labelClass}>
              <span className="block">{t("نوع الامتياز")}</span>
              {/* الأنواع من «أنواع الامتيازات المالية» (تُزاد من الإعدادات) بلغة الواجهة؛ ويُحفظ الاسم كما عُرّف */}
              <select value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value })} className={fieldClass}>
                <option value="">{t("حدد نوع الامتياز")}</option>
                {[...new Set([...types, draft.type].filter(Boolean))].map((type) => <option key={type} value={type}>{typeLabel(type)}</option>)}
              </select>
            </label>
            <label className={labelClass}>
              <span className="block">{t("قيمة الامتياز")}</span>
              <input type="number" min="0" max={MAX_AMOUNT} step="0.01" dir="ltr" value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} className={fieldClass} />
            </label>
            <div className={labelClass}>
              <span className="block">{t("شهر البداية")} <span className="font-normal text-slate-500">({t("شهر الراتب")})</span></span>
              <input type="month" dir="ltr" aria-label={t("شهر البداية")} value={draft.startMonth} onChange={(event) => changeStart(event.target.value)} className={fieldClass} />
              <div className="flex flex-wrap gap-1 pt-1">
                {[previousMonth, currentMonth].map((month) => (
                  <button key={month} type="button" data-readonly-exempt onClick={() => changeStart(month)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-normal ${draft.startMonth === month ? "border-[#004e89] bg-[#004e89] text-white" : "border-gray-300 bg-white text-slate-600 hover:bg-gray-50"}`}>
                    {monthName(month)}
                  </button>
                ))}
              </div>
            </div>
            <div className={labelClass}>
              <span className="block">{t("شهر الانتهاء")}</span>
              <input type="month" dir="ltr" aria-label={t("شهر الانتهاء")} value={draft.continuing ? "" : draft.endMonth} min={draft.startMonth || undefined} disabled={draft.continuing}
                onChange={(event) => setDraft({ ...draft, endMonth: event.target.value })} className={`${fieldClass} disabled:bg-gray-100 disabled:text-gray-400`} />
              <label className="flex items-center gap-1.5 pt-1 text-xs font-normal text-slate-600">
                <input type="checkbox" checked={draft.continuing} onChange={(event) => setDraft({ ...draft, continuing: event.target.checked, endMonth: draft.endMonth || draft.startMonth })} />
                {t("مستمر حتى إيقافه")}
              </label>
            </div>
            {/* التوضيح يظهر فقط حين تكون الأشهر صحيحة للحفظ (لا يناقض رسالة التحقق) */}
            {isMonth(draft.startMonth) && (draft.continuing || (isMonth(draft.endMonth) && draft.endMonth >= draft.startMonth)) && (
              <p className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 sm:col-span-2 lg:col-span-4">
                {draft.continuing
                  ? `${t("يُضاف إلى راتب")} ${monthName(draft.startMonth)} ${t("وكل شهر بعده حتى إيقافه")}`
                  : draft.endMonth === draft.startMonth
                    ? `${t("يُضاف إلى راتب")} ${monthName(draft.startMonth)} ${t("فقط")}`
                    : `${t("يُضاف إلى راتب كل شهر من")} ${monthName(draft.startMonth)} ${t("إلى")} ${monthName(draft.endMonth)}`}
              </p>
            )}
            <label className={`${labelClass} sm:col-span-2 lg:col-span-3`}>
              <span className="block">{t("ملاحظات")}</span>
              <input value={draft.notes} maxLength={500} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} className={fieldClass} />
            </label>
            <div className="flex items-end gap-2">
              <button type="button" data-readonly-exempt disabled={busy} onClick={() => void save()} className="rounded-md bg-[#004e89] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">{t("حفظ")}</button>
              <button type="button" data-readonly-exempt disabled={busy} onClick={() => setDraft(null)} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm">{t("إلغاء")}</button>
            </div>
          </div>
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-[#075f94] text-white">
            <tr>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("نوع الامتياز")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("قيمة الامتياز")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("شهر البداية")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("شهر الانتهاء")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("الحالة")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("ملاحظات")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("أنشئ بواسطة")}</th>
              <th className="whitespace-nowrap px-3 py-2 text-start font-medium">{t("تاريخ الإضافة")}</th>
              {canEdit && <th className="whitespace-nowrap px-3 py-2 text-center font-medium">{t("الإجراءات")}</th>}
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr><td colSpan={columns} className="py-6 text-center text-gray-400">{t("جاري التحميل...")}</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={columns} className="py-6 text-center text-gray-400">{t("لا توجد امتيازات")}</td></tr>
            ) : rows.map((row) => {
              const state = status(row);
              return (
                <tr key={row.id} className="hover:bg-gray-50/60">
                  <td className="px-3 py-2 font-medium">{typeLabel(row.type)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-emerald-700">+{money(row.amount)}</td>
                  <td className="whitespace-nowrap px-3 py-2" dir="ltr">{row.startMonth}</td>
                  <td className="whitespace-nowrap px-3 py-2">{row.endMonth ? <span dir="ltr">{row.endMonth}</span> : t("مستمر")}</td>
                  <td className="whitespace-nowrap px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${state.className}`}>{t(state.label)}</span></td>
                  <td className="max-w-48 px-3 py-2 text-gray-600">{row.notes || "—"}</td>
                  <td className="px-3 py-2 text-xs text-gray-600">{row.createdBy || "—"}{row.updatedBy ? ` (${t("عدّله")} ${row.updatedBy})` : ""}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-gray-600" dir="ltr">{row.createdAt || "—"}</td>
                  {canEdit && (
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-center gap-2">
                        <button type="button" data-readonly-exempt disabled={busy} onClick={() => openEdit(row)} className="text-[#004e89] hover:text-[#003d6b] disabled:opacity-50" title={t("تعديل")}><Pencil className="h-4 w-4" /></button>
                        <button type="button" data-readonly-exempt disabled={busy} onClick={() => void remove(row)} className="text-rose-600 hover:text-rose-800 disabled:opacity-50" title={t("حذف")}><Trash2 className="h-4 w-4" /></button>
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > 0 && (
        <p className="text-xs text-slate-600">
          {t("امتيازات الشهر الحالي")}: <strong className="text-emerald-700">{money(rows.filter((row) => row.startMonth <= currentMonth && (!row.endMonth || row.endMonth >= currentMonth)).reduce((sum, row) => sum + row.amount, 0))}</strong>
        </p>
      )}
      {!canManage && <p className="text-xs text-slate-500">{t("إضافة الامتيازات وتعديلها تتطلب صلاحية إدارة الرواتب")}</p>}
    </div>
  );
}
