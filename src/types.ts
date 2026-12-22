export interface Settings {
  رسوم_مدى: number; // e.g. 0.8
  رسوم_فيزا: number; // e.g. 1.5
  صرف_افتراضي: number; // e.g. 350
  سقف_بيبسي: number; // e.g. 400
  سقف_بيبسي_قادسية: number;
  سقف_بيبسي_مروج: number;
  سقف_بلاستيك: number; // e.g. 100
  سقف_بلاستيك_قادسية: number;
  سقف_بلاستيك_مروج: number;
  سقف_صلصات: number; // e.g. 150
  سقف_صلصات_قادسية: number;
  سقف_صلصات_مروج: number;
  سقف_ديزل_قادسية: number; // e.g. 50
  سقف_ديزل_مروج: number; // e.g. 30
  زيادة_عالي: number; // e.g. 25 (%)
  نسبة_قادسية_ديزل: number; // e.g. 70
  نسبة_مروج_ديزل: number; // e.g. 30
  ايام_مقارنة: number; // e.g. 7
  سقف_نسبة_السلفة_القصوى: number; // النسبة القصوى للسلفة المسجلة بالاعدادات
}

export interface ExtraPurchase {
  name: string;
  amt: number;
}

export interface OtherExpense {
  name: string;
  amt: number;
}

export interface DailyEntry {
  id: string; // e.g., branch-date
  date: string; // YYYY-MM-DD
  branch: 'القادسية' | 'المروج';
  sarf: number;
  cash_box: number;
  cash_purchases: number;
  
  // Detalized purchases
  pur_gas?: number;
  pur_bread?: number;
  pur_veg?: number;
  pur_groc?: number;
  pur_extras?: ExtraPurchase[];

  // POS mada/visa
  mada1: number;
  mada2: number;
  mada3: number;
  visa1: number;
  visa2: number;
  visa3: number;

  pos_net: number; // computed
  cash_net: number; // computed
  total_sales: number; // computed

  // Expenses
  makhzan: number;
  
  pepsi_paid: number;
  pepsi_type?: 'payment' | 'invoice';
  pepsi_carry_prev: number;
  pepsi_deduct: number;
  pepsi_carry_next: number;

  plastic_paid: number;
  plastic_type?: 'payment' | 'invoice';
  plastic_carry_prev: number;
  plastic_deduct: number;
  plastic_carry_next: number;

  sauces_paid: number;
  sauces_type?: 'payment' | 'invoice';
  sauces_carry_prev: number;
  sauces_deduct: number;
  sauces_carry_next: number;

  gas: number;
  vegetables: number;
  bread: number;
  grocery: number;

  diesel_paid: number;
  diesel_type?: 'payment' | 'invoice';
  diesel_carry_prev: number;
  diesel_deduct: number;
  diesel_carry_next: number;

  others: OtherExpense[];
  fixed_deduct: number;
  fixed_note: string;
  notes: string;

  pepsi_cap?: number;
  plastic_cap?: number;
  sauces_cap?: number;
  diesel_cap?: number;

  // Second Accountant & Delivery Extension
  delivery_count?: number;
  delivery_rate?: number;
  entered_by?: string;
  review_status?: 'draft' | 'pending_review' | 'approved';
  extra_pos_devices?: { name?: string; mada: number; visa: number }[];

  net_day: number; // computed net profit
}

export interface SharedDiesel {
  id: string;
  date: string;
  total: number;
  notes: string;
  q_share: number;
  m_share: number;
}

export interface TaxInvoiceItem {
  name: string;
  qty: string | number;
  price_with_tax: number;
  category?: string; // نوع السلعة لتتبع المشتريات والمخزون
}

export interface TaxInvoice {
  id: string;
  date: string;
  branch: 'القادسية' | 'المروج';
  company: string;
  invoice_no: string;
  invoice_date: string;
  amount: number;
  items?: TaxInvoiceItem[];
  createdBy?: string;
  status?: 'approved' | 'pending' | 'rejected';
  rawImage?: string;
  fileType?: string;
}

export interface TaxCashEntry {
  id: string; // e.g. `${branch}_${date}`
  branch: 'القادسية' | 'المروج';
  date: string;
  cash: number;
  updatedAt?: string;
}

export interface Purchase {
  id: string;
  name: string; // اسم المنتج أو السلعة
  date: string; // تاريخ الشراء (YYYY-MM-DD)
  qty: number | string; // الكمية المشحونة أو المشتراة
  type: 'direct' | 'split'; // مباشر أم مجزأ
  price: number; // التكلفة الصافية
  branch: 'القادسية' | 'المروج' | 'الكل'; // الفرع
  status: 'active' | 'depleted'; // حالة المخزون: نشط أم نفذ بالكامل
  source: 'manual' | 'invoice'; // مصدر الإدخال: يدوي أم تلقائي من الكشوفات
  depletedDate?: string; // تاريخ نفاذ السلعة بالكامل من المخزون
  invoiceId?: string; // لربطه بالفاتورة أو اليومية
  category?: string; // نوع السلعة للتصنيف والمراقبة
}

export interface UnifiedUser {
  id: string; // Equal to username
  username: string;
  displayName: string;
  password: string;
  role: 'مدير' | 'محاسب' | 'مدخل فواتير' | 'محاسب ثان';
  status: 'نشط' | 'موقوف';
  branch?: 'الكل' | 'القادسية' | 'المروج';
  createdAt: string;
  canEnterInvoices?: boolean;
}

export interface Employee {
  id: string;
  name: string;
  job: string;
  salary: number; // monthly base salary
  advanceLimitPercent: number; // default 25, manager can increase
  requiredArrivalTime: string; // e.g. "04:00 PM"
  requiredDepartureTime: string; // e.g. "01:00 AM"
  phone?: string;
  createdAt: string;
  insuranceDeduction?: number; // خصم التأمينات الاجتماعية
  unexcusedAbsenceDays?: number; // أيام الغياب بدون عذر
  excusedAbsenceDays?: number; // أيام الغياب بعذر
}

export interface EmployeeAdvance {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string; // YYYY-MM-DD
  amount: number;
  notes: string;
  createdAt: string;
}

export interface EmployeeAttendance {
  id: string; // employeeId-date
  employeeId: string;
  employeeName: string;
  date: string; // YYYY-MM-DD
  arrivalTime: string; // e.g. "04:15 PM"
  departureTime: string; // e.g. "01:00 AM"
  latenessMinutes: number;
  deductionAmount: number;
  oralWarning: boolean; // if true, it was simple lateness oral warning (first 3 times)
  latenessCategory: 'simple' | 'medium' | 'large' | 'severe' | 'none';
  notes: string;
  hasExcuse?: boolean; // عذر لعدم احتساب الخصم
  createdAt: string;
}

export interface EmployeeViolation {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string; // YYYY-MM-DD
  description: string; // وصف المخالفة
  type: 'warning' | 'deduction'; // تنبيه فقط أو حسم
  deductionAmount: number; // مبلغ الحسم المالي
  createdAt: string;
}

export interface EmployeeDeductionConfig {
  id: string;
  simpleThresholdMinutes: number; // default: 15
  mediumThresholdMinutes: number; // default: 30
  largeThresholdMinutes: number; // default: 60
  simpleMaxWarnings: number; // default: 3
  simpleDeductionHours: number; // default: 1
  mediumDeductionHours: number; // default: 3
  largeDeductionDayFraction: number; // default: 0.5 (half day)
  severeDeductionDayFraction: number; // default: 1.0 (full day)
  updatedAt?: string;
}

export interface BakeryEntry {
  id: string; // branch-date
  date: string; // YYYY-MM-DD
  branch: 'القادسية' | 'المروج';
  arrived_turkish_large: number;
  arrived_turkish_small: number;
  arrived_italian: number;
  arrived_samouli: number;
  arrived_samoon_small: number;
  arrived_samoon_large: number;

  sold_sarokh_turkish: number;
  sold_sandwich_small: number;
  sold_sarokh_double: number;
  sold_shawarma_arabic_small: number;
  sold_shawarma_arabic_medium: number;
  sold_shawarma_arabic_large: number;
  sold_iskander_small: number;
  sold_iskander_medium: number;
  sold_iskander_large: number;
  sold_iskander_italian: number;
  sold_sarokh_samouli: number;
  sold_shawarma_iraqi_small: number;
  sold_shawarma_iraqi_large: number;

  wasted_turkish_large: number;
  wasted_turkish_small: number;
  wasted_italian: number;
  wasted_samouli: number;
  wasted_samoon_small: number;
  wasted_samoon_large: number;

  staff_turkish_large: number;
  staff_turkish_small: number;
  staff_italian: number;
  staff_samouli: number;
  staff_samoon_small: number;
  staff_samoon_large: number;

  shared_turkish_large: number;
  shared_turkish_small: number;
  shared_italian: number;
  shared_samouli: number;
  shared_samoon_small: number;
  shared_samoon_large: number;

  actual_sales?: number;
  notes?: string;
  createdAt?: string;
}

export interface DrinkItemState {
  prev_stock: number;
  arrived_cartons: number;
  sold_cashier: number;
  current_stock: number;
}

export interface DrinksEntry {
  id: string;
  date: string;
  branch: 'القادسية' | 'المروج';
  
  pepsi: DrinkItemState;
  sevenup: DrinkItemState;
  dew: DrinkItemState;
  citrus: DrinkItemState;
  
  pepsi_diet: DrinkItemState;
  sevenup_diet: DrinkItemState;
  dew_diet: DrinkItemState;
  citrus_diet: DrinkItemState;

  notes?: string;
  createdAt?: string;
}

export interface InstallmentInvoice {
  id: string;
  category: 'pepsi' | 'plastic' | 'sauces' | 'diesel';
  branch: 'القادسية' | 'المروج';
  date: string; // Invoice date formatted as YYYY-MM-DD
  enteredAt: string; // Exact timestamp when recorded (ISO or formatted)
  enteredBy: string; // "محاسب ثان" | "مدير" | username
  originalAmount: number; // Original invoice gross sum
  paidAmount: number; // Sum paid off so far
  remainingAmount: number; // Balance left to be paid
  status: 'active' | 'queued' | 'completed'; // active: currently deducting; queued: waiting for previous invoice to finish; completed: fully paid
  completedDate?: string | null; // Date when final installment was settled
  estimatedCompletionDate?: string | null; // Projected completion date based on ceiling
  actualStartDate?: string | null; // Date when deduction actually began
  wasDelayed?: boolean; // Whether start was delayed due to a prior active invoice
  delayReason?: string; // Arabic explanation, e.g. "تم تأخير البدء لوجود فاتورة سابقة قيد السداد"
  notes?: string;
}

export interface VegGrocItem {
  id: string;
  category: 'خضار' | 'منظفات_وبقالة';
  name: string;
  price: number;
  invoiceImage?: string; // Base64 data URL for invoice photo
  enteredBy?: string;
  enteredAt?: string;
  status: 'pending' | 'approved';
}

export interface SecondAccountantGrocItem {
  id: string;
  amt: number;
}

export interface VegGrocRecord {
  id: string; // `${branch}-${date}`
  branch: 'القادسية' | 'المروج';
  date: string; // YYYY-MM-DD
  items: VegGrocItem[];
  totalVeg: number;
  totalGroc: number;
  status: 'new' | 'pending' | 'approved';
  approvedAt?: string;
  approvedBy?: string;

  // Second Accountant additions (مبالغ إجمالية من المحاسب الثاني)
  secondAccountantExtraVeg?: number;
  secondAccountantExtraGrocItems?: SecondAccountantGrocItem[];
  secondAccountantTotalVeg?: number;
  secondAccountantTotalGroc?: number;
  secondAccountantStatus?: 'pending' | 'approved';
  secondAccountantEnteredBy?: string;
  secondAccountantEnteredAt?: string;

  // Combined totals (المجموع الكلي المعتمد: عبدالله + المحاسب الثاني)
  combinedTotalVeg?: number;
  combinedTotalGroc?: number;
  combinedGrandTotal?: number;
}

export interface SkewerAuditEntry {
  id: string; // `${branch}-${date}`
  date: string; // YYYY-MM-DD
  branch: 'القادسية' | 'المروج';
  skewerSize: number | '';
  expectedAmount: number | '';
  turkishLarge: number; // 10 SAR each
  turkishSmall: number; // 5 SAR each
  samouli: number; // 10 SAR each
  italian: number; // 18 SAR each
  notes?: string;
  updatedAt?: string;
}

