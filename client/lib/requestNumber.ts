/**
 * رقم الطلب (HR-31، كسمارت): رقم تسلسلي واحد للطلبات وطلبات الإجازة (عمود request_no) يعطيه الخادم عند الإرسال ولا يتغير.
 * قبل تحديث قاعدة البيانات لا يوجد العمود فيُعرض «—».
 */
export const requestNumberOf = (row: unknown): number | null => {
  const value = Number((row as { request_no?: unknown } | null)?.request_no);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** النص المعروض (أرقام إنجليزية دائمًا، بلا فواصل كرقم سمارت) */
export const requestNumberText = (value: number | null | undefined) => (value ? String(value) : "—");

/** البحث برقم الطلب: «12» أو «#12» */
export const matchesRequestNumber = (value: number | null | undefined, keyword: string) => {
  const digits = keyword.trim().replace(/^#/, "");
  return Boolean(value) && /^\d+$/.test(digits) && String(value).includes(digits);
};

/** عنوان الخانة: «رقم الطلب» في القاموس مترجم لطلبات المبيعات (Order number)، فطلبات الموارد البشرية لها عنوانها */
export const requestNumberLabel = (locale: string) => (locale === "en" ? "Request No." : "رقم الطلب");
