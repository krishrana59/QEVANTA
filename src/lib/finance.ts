import { z } from "zod";

export const financeMethods = ["cash","upi","bank","card","other"] as const;
export const incomeCategories = {
  customer_advance: {label:"Customer advance",order:true},
  order_payment: {label:"Partial payment",order:true},
  remaining_payment: {label:"Remaining order payment",order:true},
  product_sale: {label:"Product sale",order:false},
  service_income: {label:"Service income",order:false},
  other_income: {label:"Other income",order:false},
} as const;
export type IncomeCategory = keyof typeof incomeCategories;
export const financePeriods = ["today","yesterday","week","month","year","custom"] as const;
export const financeKinds = ["advance","upi","receipt","expense","refund","receipt_reversal","expense_reversal"] as const;
export type FinanceMethod = typeof financeMethods[number];
export type FinancePeriod = typeof financePeriods[number];
export type FinanceKind = typeof financeKinds[number];
export const methodLabel: Record<FinanceMethod | "unspecified",string> = {
  cash:"Cash",upi:"UPI",bank:"Bank transfer",card:"Card",other:"Other",unspecified:"Unspecified",
};
export const kindLabel: Record<FinanceKind,string> = {
  advance:"Advance",upi:"Confirmed UPI",receipt:"Receipt",expense:"Expense",refund:"Refund",
  receipt_reversal:"Receipt reversal",expense_reversal:"Expense reversal",
};
export type FinanceFilters = {
  page?:number; search?:string; period?:FinancePeriod; from_day?:string; to_day?:string; cutoff?:string;
  kind?:string; method?:string; customer?:string;
};
export type FinanceAction = "receipt" | "expense" | "edit_expense" | "reverse_expense" | "refund" | "reverse_receipt";
export type FinanceWrite = {
  action:FinanceAction; date:string; amount?:number; method?:FinanceMethod; target?:string;
  target_kind?:FinanceKind; order?:string; category?:string; label?:string; notes?:string; reason?:string; reference?:string;
};

const money = z.number().int();
const day = z.iso.date();
export const financeOverview = z.object({
  today:day, from:day, to:day, zone:z.string(), step:z.enum(["day","week","month"]),
  totals:z.object({received:money,refunds:money,expenses:money,surplus:money,outstanding:money,estimated:money}),
  trend:z.array(z.object({date:day,income:money,expense:money,refund:money,reversal:money})),
  categories:z.array(z.object({category:z.string(),amount:money})),
});
const transaction = z.object({
  id:z.uuid(),kind:z.enum(financeKinds),day,recorded_at:z.string(),amount:money,
  method:z.enum([...financeMethods,"unspecified"]),label:z.string(),category:z.string().nullable(),notes:z.string(),
  reference:z.string().nullable(),order_id:z.uuid().nullable(),order_no:money.nullable(),customer_name:z.string().nullable(),
  origin_kind:z.enum(financeKinds).nullable(),origin_id:z.uuid().nullable(),actor:z.uuid().nullable(),
  refundable:money,active_expense:z.boolean(),
});
export const financeTransactions = z.object({total:money,cutoff:z.string(),rows:transaction.array()});
export type FinanceTransaction = z.infer<typeof transaction>;
const payable = z.object({
  id:z.uuid(),order_no:money.nullable(),description:z.string().nullable(),customer_id:z.uuid().nullable(),
  name:z.string(),created_at:z.string(),balance:money,order_total:money,received:money,orders:money,
});
export const financeOutstanding = z.object({total:money,rows:payable.array()});
export type FinanceOutstandingRow = z.infer<typeof payable>;

const localDate = new Intl.DateTimeFormat("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
export function formatFinanceDay(value:string) {
  return localDate.format(new Date(value+"T12:00:00Z"));
}
function encodeCsv(rows: (string | number)[][]) {
  function cell(value:string | number) {
    if (typeof value==="number") return value.toFixed(2);
    const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(value) ? "'"+value : value;
    return '"' + safe.replaceAll('"','""') + '"';
  }
  return "\uFEFF" + rows.map(row=>row.map(cell).join(",")).join("\r\n");
}

export function signedFinanceAmount(kind:FinanceKind,amount:number) {
  return (["refund","receipt_reversal","expense"].includes(kind) ? -1 : 1)*amount;
}

export function financeCategoryLabel(row:Pick<FinanceTransaction,"kind" | "category">) {
  const category=row.category ?? "";
  if (row.kind!=="expense" && row.kind!=="expense_reversal" && Object.hasOwn(incomeCategories,category)) {
    return incomeCategories[category as IncomeCategory].label;
  }
  return category;
}

export function financeCsv(rows: FinanceTransaction[]) {
  return encodeCsv([
    ["Date","Type","Description","Category","Method","Order","Customer","Reference","Notes","Amount INR","Recorded at","Recorded by","Transaction ID","Original transaction ID"],
    ...rows.map(row=>[
      row.day,kindLabel[row.kind],row.label,financeCategoryLabel(row),methodLabel[row.method],row.order_no ? "SO-"+row.order_no : "",
      row.customer_name ?? "",row.reference ?? "",row.notes,
      signedFinanceAmount(row.kind,row.amount)/100,
      row.recorded_at,row.actor ?? "",row.id,row.origin_id ?? "",
    ]),
  ]);
}

export function financeReportCsv(report:z.infer<typeof financeOverview>) {
  const {totals}=report;
  return encodeCsv([
    ["Section","Date or category","Payments received INR","Refunds and reversals INR","Expenses INR",
      "Expense reversals INR","Net cash surplus INR","Outstanding INR","Estimated order value INR"],
    ["Summary",report.from+" to "+report.to,totals.received/100,totals.refunds/100,totals.expenses/100,
      "",totals.surplus/100,totals.outstanding/100,totals.estimated/100],
    ...report.trend.map(row=>["Cash flow",row.date,row.income/100,row.refund/100,row.expense/100,row.reversal/100,
      (row.income-row.refund-row.expense+row.reversal)/100,"",""]),
    ...report.categories.map(row=>["Net expenses by category",row.category,"","",row.amount/100,"","","",""]),
  ]);
}
