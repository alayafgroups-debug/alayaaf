import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import Layout from "@/components/Layout";
import { Search, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";
import { fetchAllRows } from "@/lib/fetchAll";
import { hrRequestErrorText } from "@/lib/hrErrors";
import { isEmployeeActive } from "@/lib/employeeStatus";
import { isSaudiNationality } from "@/lib/hrStatus";
import { monthRange, riyadhMonth } from "@/lib/hrDates";
import { allowancesForPeriod, loadPayrollPolicy } from "@/lib/payrollCalc";
import { GOSI_TYPE_NEW_SYSTEM, GOSI_WAGE_CAP, gosiEffectiveFile, gosiExcluded, gosiInScope, gosiShares, type GosiShares } from "@/lib/gosi";
import { useI18n } from "@/i18n";
import { canManagePerm, fetchIsMainAdmin, readUserSession } from "@/lib/authSession";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import InsuranceBulkDialog, { type InsuranceBulkTarget } from "@/components/hr/InsuranceBulkDialog";

/**
 * التأمينات الاجتماعية: الاشتراك الشهري المتوقع لكل موظف فعال من بيانات ملفه (لا من مسير الرواتب).
 * المصدر نفسه الذي يحسب به مسير الرواتب حصة الموظف (lib/gosi): أجر الاشتراك = الأساسي + بدل السكن بحد 45,000،
 * السعودي 9.75% موظف و11.75% منشأة، وغير السعودي 2% منشأة فقط.
 * HR-23: الصفحة للسعوديين والمقيمين الأساسيين (على كفالة الشركة) فقط؛ والتسجيل الشامل (إعداد الرواتب) يجعل الشمول والنوع
 * من الجنسية ونوع التوظيف لا من حقل الملف، كما يحسبه مسير الرواتب.
 * HR-24: تحديد موظفين وتسجيلهم في التأمينات (أو إلغاء شمولهم) من الصفحة بدل تعديل كل ملف.
 */
type Row = {
  id: string;
  empId: string;
  name: string;
  /** الاسم الكامل بالإنجليزية من ملف الموظف (first_name) للواجهة الإنجليزية */
  nameEn: string;
  nationality: string;
  coverage: "included" | "excluded" | "unset";
  insuranceType: string;
  startDate: string;
  shares: GosiShares;
  capped: boolean;
  /** سعودي ملفه "غير مشمول" ويُخصم منه لأن إعداد اتباع الحقل مطفأ */
  flagIgnored: boolean;
  /** قيم ملف الموظف كما هي (للتسجيل الجماعي) */
  fileInsurance: string;
  fileType: string;
};

const COVERAGE_LABELS: Record<Row["coverage"], string> = { included: "مشمول", excluded: "غير مشمول", unset: "غير محدد" };
const COVERAGE_ORDER: Row["coverage"][] = ["included", "excluded", "unset"];

export default function HRInsuranceSocial() {
  const { t, direction, locale, formatNumber, formatDate } = useI18n();
  const [items, setItems] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  // فلتر الشمول بجانب البحث
  const [coverageFilter, setCoverageFilter] = useState<"" | Row["coverage"]>("");
  const [policyError, setPolicyError] = useState(false);
  const [autoCoverage, setAutoCoverage] = useState(false);
  // مقيمون غير أساسيين (متعاون وغيره) لا تشملهم الصفحة
  const [outOfScope, setOutOfScope] = useState(0);
  // HR-24: التسجيل الجماعي — تعديل التأمينات في الملف لمن يدير الموظفين والرواتب (ولا يعدّل أحد سجله إلا مدير النظام)
  const { permissions } = useRolePermissions();
  const canRegister = canManagePerm(permissions, "hr.employees", "module.hr") && canManagePerm(permissions, "hr.payroll", "module.hr");
  const [isMainAdmin, setIsMainAdmin] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  // المحددون لحظة فتح النافذة (إعادة التحميل بعد الحفظ تمسح التحديد)
  const [bulkSnapshot, setBulkSnapshot] = useState<InsuranceBulkTarget[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const session = readUserSession() as { empId?: unknown; name?: unknown } | null;
  const ownEmpId = String(session?.empId ?? "").trim();
  const ownName = String(session?.name ?? "").trim();
  const isOwn = (row: Row) => Boolean(ownEmpId) && row.empId.trim() === ownEmpId && (!ownName || row.name.trim() === ownName);

  useEffect(() => {
    let cancelled = false;
    void fetchIsMainAdmin().then((value) => { if (!cancelled) setIsMainAdmin(value); });
    return () => { cancelled = true; };
  }, []);

  const money = (value: number) => formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const percent = (rate: number) => `${formatNumber(rate * 100, { maximumFractionDigits: 2 })}%`;

  useEffect(() => {
    const load = async () => {
      setLoading(true); setError("");
      try {
        const policyResult = await loadPayrollPolicy();
        const follow = policyResult.policy.gosiFollowEmployeeFlag;
        const includeHousing = policyResult.policy.gosiIncludeHousing;
        const auto = policyResult.policy.gosiAutoCoverage;
        setAutoCoverage(auto);
        setPolicyError(Boolean(policyResult.error));
        const rows = await fetchAllRows<Record<string, unknown>>((from, to) => supabase
          .from("employees")
          .select("id, emp_id, name, first_name, nationality, status, employment_type, base_salary, allowances, social_insurance, social_insurance_type, social_insurance_start_date")
          .order("name")
          .order("id")
          .range(from, to));
        const month = riyadhMonth();
        const { from, to } = monthRange(month);
        const active = rows.filter((row) => isEmployeeActive(row.status));
        const inScope = active.filter((row) => gosiInScope(row.nationality, row.employment_type));
        setOutOfScope(active.length - inScope.length);
        setItems(inScope.map((row) => {
          const basic = Math.max(0, Number(row.base_salary) || 0);
          const { housing } = allowancesForPeriod(row.allowances, from, to);
          // الشمول والنوع كما يحسبهما مسير الرواتب: من الملف، أو من الجنسية ونوع التوظيف مع التسجيل الشامل
          const effective = gosiEffectiveFile({ nationality: row.nationality, employmentType: row.employment_type, socialInsurance: row.social_insurance, insuranceType: row.social_insurance_type }, auto);
          const flag = effective.socialInsurance;
          const coverage: Row["coverage"] = gosiExcluded(flag) ? "excluded" : ["نعم", "مشمول"].includes(flag) ? "included" : "unset";
          return {
            id: String(row.id),
            empId: String(row.emp_id ?? ""),
            name: String(row.name ?? ""),
            nameEn: String(row.first_name ?? "").trim(),
            nationality: String(row.nationality ?? ""),
            coverage,
            insuranceType: effective.insuranceType,
            startDate: String(row.social_insurance_start_date ?? "").slice(0, 10),
            shares: gosiShares({ nationality: row.nationality, socialInsurance: flag, insuranceType: effective.insuranceType, basic, housing: includeHousing ? housing : 0, month, followFlag: follow }),
            capped: basic + (includeHousing ? housing : 0) > GOSI_WAGE_CAP,
            flagIgnored: !auto && !follow && coverage === "excluded" && isSaudiNationality(row.nationality),
            fileInsurance: String(row.social_insurance ?? "").trim(),
            fileType: String(row.social_insurance_type ?? "").trim(),
          };
        }));
        setSelected(new Set());
      } catch (loadError) {
        setError(hrRequestErrorText(loadError, t("تعذر تحميل بيانات التأمينات")));
        setItems([]);
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [t, reloadKey]);

  // الاسم بلغة الواجهة: الإنجليزي من الملف في الواجهة الإنجليزية، وإلا العربي
  const displayName = (row: Row) => (locale === "en" ? row.nameEn || row.name : row.name || row.nameEn);
  const searched = useMemo(() => {
    const query = search.trim().toLowerCase();
    return items.filter((item) => !query || item.name.toLowerCase().includes(query) || item.nameEn.toLowerCase().includes(query) || item.empId.toLowerCase().includes(query));
  }, [items, search]);
  const filtered = useMemo(() => searched.filter((item) => !coverageFilter || item.coverage === coverageFilter), [coverageFilter, searched]);
  const coverageCounts = useMemo(() => {
    const counts: Record<Row["coverage"], number> = { included: 0, excluded: 0, unset: 0 };
    searched.forEach((item) => { counts[item.coverage] += 1; });
    return counts;
  }, [searched]);
  const totals = useMemo(() => filtered.filter((item) => !item.shares.excluded).reduce((sum, item) => ({
    wage: sum.wage + item.shares.wage,
    employee: sum.employee + item.shares.employee,
    employer: sum.employer + item.shares.employer,
    total: sum.total + item.shares.total,
  }), { wage: 0, employee: 0, employer: 0, total: 0 }), [filtered]);
  const unsetSaudis = autoCoverage ? 0 : items.filter((item) => item.coverage === "unset" && isSaudiNationality(item.nationality)).length;
  // التحديد للظاهر فقط؛ سجلك لا يُحدَّد إلا لمدير النظام
  const selectable = filtered.filter((row) => isMainAdmin || !isOwn(row));
  const allSelected = selectable.length > 0 && selectable.every((row) => selected.has(row.id));
  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const bulkTargets: InsuranceBulkTarget[] = selectable.filter((row) => selected.has(row.id)).map((row) => ({
    id: row.id, empId: row.empId, name: displayName(row), nationality: row.nationality,
    fileInsurance: row.fileInsurance, fileType: row.fileType, fileStart: row.startDate,
  }));
  const ignoredFlags = items.filter((item) => item.flagIgnored).length;

  return (
    <Layout>
      <div className="mx-auto max-w-[1600px] space-y-6 p-6" dir={direction}>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{t("التأمينات الاجتماعية")}</h1>
          <p className="mt-1 text-sm text-gray-500">{t("الاشتراك الشهري المتوقع من بيانات ملف الموظف وإعدادات حساب الراتب: أجر الاشتراك = الأساسي (أو الأساسي + بدل السكن إن فُعّل الإعداد)، بحد 45,000. السعودي: 9.75% على الموظف و11.75% على المنشأة. غير السعودي: 2% على المنشأة فقط")}</p>
          <p className="mt-1 text-xs text-gray-500">{t("السعودي المسجّل أول مرة في التأمينات من 3 يوليو 2024 (نوع «النظام الجديد» في ملفه): نسبة المعاشات ترتفع 0.5% كل يوليو على الطرفين حتى 11% في 2028")}</p>
        </div>

        <div className={`rounded border p-3 text-sm ${autoCoverage ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-sky-200 bg-sky-50 text-sky-800"}`}>
          <p>{t("تظهر هنا التأمينات للسعوديين والمقيمين الأساسيين (على كفالة الشركة) فقط.")}{outOfScope > 0 && <> {t("لا يظهر")} {formatNumber(outOfScope)} {t("مقيم غير أساسي (متعاون وغيره).")}</>}</p>
          <p className="mt-1">
            {autoCoverage
              ? t("التسجيل الشامل مفعّل: كل سعودي مشمول وتُخصم حصته، وكل مقيم أساسي مشمول بتأمين الأجانب، دون الرجوع إلى حقل التأمينات في ملف الموظف.")
              : t("لتسجيل الجميع دفعة واحدة (كل سعودي مشمول وتُخصم حصته، وكل مقيم أساسي مشمول بتأمين الأجانب) فعّل «التسجيل الشامل في التأمينات الاجتماعية» من")}
            {!autoCoverage && <> <Link to="/hr/payroll/settings" className="font-semibold underline">{t("إعدادات حساب الراتب")}</Link>.</>}
          </p>
        </div>

        {unsetSaudis > 0 && (
          <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            {formatNumber(unsetSaudis)} {t("موظف سعودي حقل التأمينات في ملفه غير محدد؛ يُعامل مشمولًا ويُخصم من راتبه. حدّد الحقل في ملف الموظف (نعم أو لا)")}
          </div>
        )}
        {ignoredFlags > 0 && (
          <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            {formatNumber(ignoredFlags)} {t("موظف سعودي ملفه «غير مشمول» وتُخصم منه حصة التأمينات لأن إعداد «اتباع حقل التأمينات» مطفأ. إن كان غير مشمول فعلًا فصحّح ملفات البقية ثم فعّل الإعداد من إعدادات حساب الراتب")}
          </div>
        )}
        {policyError && <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{t("تعذر قراءة إعدادات حساب الراتب؛ الأرقام بالإعداد الافتراضي")}</div>}
        {error && <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

        <div className="overflow-hidden rounded-lg border bg-white shadow-sm">
          <div className="flex items-center justify-between border-b p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-72">
                <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <Input placeholder={t("بحث بالاسم أو الرقم الوظيفي...")} value={search} onChange={(event) => { setSearch(event.target.value); setSelected(new Set()); }} className="pr-9" />
              </div>
              <div className="relative">
                <ShieldCheck className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <select
                  value={coverageFilter}
                  onChange={(event) => { setCoverageFilter(event.target.value as typeof coverageFilter); setSelected(new Set()); }}
                  aria-label={t("الشمول")}
                  title={t("الشمول")}
                  className={`h-10 rounded-md border bg-white pe-3 ps-9 text-sm ${coverageFilter ? "border-[#004e89] text-[#004e89]" : "border-input text-gray-700"}`}
                >
                  <option value="">{t("كل حالات الشمول")} ({formatNumber(searched.length)})</option>
                  {COVERAGE_ORDER.map((key) => (
                    <option key={key} value={key}>{t(COVERAGE_LABELS[key])} ({formatNumber(coverageCounts[key])})</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {canRegister && (
                <button type="button" disabled={bulkTargets.length === 0} onClick={() => { setBulkSnapshot(bulkTargets); setBulkOpen(true); }}
                  className="flex items-center gap-1 rounded bg-[#004e89] px-3 py-2 text-sm text-white disabled:opacity-50" title={t("تسجيل المحددين في التأمينات")}>
                  <ShieldCheck className="h-4 w-4" />{t("تسجيل المحددين في التأمينات")} ({formatNumber(bulkTargets.length)})
                </button>
              )}
              <span className="text-sm text-gray-500">{formatNumber(filtered.length)} {t("موظف")}</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1200px] text-right text-sm">
              <thead className="bg-[#004e89] text-white">
                <tr>
                  {canRegister && (
                    <th className="w-10 px-3 py-3">
                      <input type="checkbox" checked={allSelected} disabled={selectable.length === 0} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((row) => row.id)))} aria-label={t("تحديد الكل")} title={t("تحديد الكل")} />
                    </th>
                  )}
                  <th className="px-3 py-3 font-medium">{t("الرقم الوظيفي")}</th>
                  <th className="px-3 py-3 font-medium">{t("الاسم")}</th>
                  <th className="px-3 py-3 font-medium">{t("الجنسية")}</th>
                  <th className="px-3 py-3 font-medium">{t("الشمول")}</th>
                  <th className="px-3 py-3 font-medium">{t("نوع التأمين")}</th>
                  <th className="px-3 py-3 font-medium">{t("أجر الاشتراك")}</th>
                  <th className="px-3 py-3 font-medium">{t("حصة الموظف")}</th>
                  <th className="px-3 py-3 font-medium">{t("حصة المنشأة")}</th>
                  <th className="px-3 py-3 font-medium">{t("الإجمالي")}</th>
                  <th className="px-3 py-3 font-medium">{t("تاريخ الاشتراك")}</th>
                </tr>
              </thead>
              <tbody className="divide-y bg-white">
                {loading ? (
                  <tr><td colSpan={canRegister ? 11 : 10} className="py-8 text-center text-gray-400">{t("جاري التحميل...")}</td></tr>
                ) : filtered.length === 0 ? (
                  <tr><td colSpan={canRegister ? 11 : 10} className="py-8 text-center text-gray-400">{t("لا توجد بيانات")}</td></tr>
                ) : filtered.map((row) => (
                  <tr key={row.id} className="hover:bg-gray-50/50">
                    {canRegister && (
                      <td className="px-3 py-2 text-center">
                        <input type="checkbox" disabled={!isMainAdmin && isOwn(row)} checked={selected.has(row.id)} onChange={() => toggle(row.id)} aria-label={`${t("تحديد")} ${displayName(row)}`} title={!isMainAdmin && isOwn(row) ? t("لا تعدّل تأميناتك في سجلك؛ يعدّلها مسؤول آخر") : ""} />
                      </td>
                    )}
                    <td className="px-3 py-2">{row.empId || "—"}</td>
                    <td className="px-3 py-2 font-medium">{displayName(row)}</td>
                    <td className="px-3 py-2">{row.nationality ? t(row.nationality) : "—"}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-2 py-1 text-xs font-semibold ${row.coverage === "included" ? "bg-emerald-50 text-emerald-700" : row.coverage === "excluded" ? "bg-slate-100 text-slate-600" : "bg-amber-50 text-amber-700"}`}>{t(COVERAGE_LABELS[row.coverage])}</span>
                      {row.flagIgnored && <span className="ms-1 text-xs text-amber-700">({t("يُخصم")})</span>}
                    </td>
                    <td className="px-3 py-2">{row.insuranceType ? t(row.insuranceType) : "—"}{row.insuranceType === GOSI_TYPE_NEW_SYSTEM && <span className="block text-xs text-gray-500">{t("أول تسجيل من 3 يوليو 2024")}</span>}</td>
                    <td className="px-3 py-2">{money(row.shares.wage)}{row.capped && <span className="ms-1 text-xs text-gray-500">({t("الحد الأعلى")})</span>}</td>
                    <td className="px-3 py-2">{money(row.shares.employee)} <span className="text-xs text-gray-500">{percent(row.shares.employeeRate)}</span></td>
                    <td className="px-3 py-2">{money(row.shares.employer)} <span className="text-xs text-gray-500">{percent(row.shares.employerRate)}</span></td>
                    <td className="px-3 py-2 font-semibold">{money(row.shares.total)}</td>
                    <td className="px-3 py-2">{row.startDate ? formatDate(row.startDate) : "—"}</td>
                  </tr>
                ))}
              </tbody>
              {!loading && filtered.length > 0 && (
                <tfoot className="bg-slate-50 font-semibold">
                  <tr>
                    <td className="px-3 py-3" colSpan={canRegister ? 6 : 5}>{t("الإجمالي")} ({t("ر.س")})</td>
                    <td className="px-3 py-3">{money(totals.wage)}</td>
                    <td className="px-3 py-3">{money(totals.employee)}</td>
                    <td className="px-3 py-3">{money(totals.employer)}</td>
                    <td className="px-3 py-3">{money(totals.total)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </div>
      <InsuranceBulkDialog
        open={bulkOpen}
        targets={bulkSnapshot}
        autoCoverage={autoCoverage}
        onClose={() => setBulkOpen(false)}
        onDone={() => setReloadKey((key) => key + 1)}
      />
    </Layout>
  );
}
