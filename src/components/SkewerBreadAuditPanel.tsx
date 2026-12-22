import React, { useEffect, useMemo, useState, useCallback } from "react";
import * as XLSX from "xlsx";
import {
  Calendar,
  Save,
  FileSpreadsheet,
  FileDown,
  RefreshCw,
  Scale,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Clock,
  BookmarkCheck,
  RotateCcw,
  FileCheck2,
} from "lucide-react";
import { DailyEntry, SkewerAuditEntry } from "../types";
import OfficialDeficitReportModal from "./OfficialDeficitReportModal";

export const BREAD_PRICES = {
  turkishLarge: 10, // تركي كبير: 10 ريال
  turkishSmall: 5,  // تركي صغير: 5 ريال
  samouli: 10,      // صامولي: 10 ريال
  italian: 18,      // إيطالي: 18 ريال
} as const;

export const SKEWER_PRICE_POINTS: ReadonlyArray<{ size: number; amount: number }> = [
  { size: 50, amount: 4000 },
  { size: 55, amount: 4300 },
  { size: 60, amount: 4700 },
  { size: 65, amount: 5000 },
  { size: 70, amount: 5300 },
];

export function calculateExpectedSkewerAmount(size: number | ""): number | "" {
  if (size === "" || !Number.isFinite(size) || size <= 0) return "";

  const exact = SKEWER_PRICE_POINTS.find((p) => p.size === size);
  if (exact) return exact.amount;

  const first = SKEWER_PRICE_POINTS[0];
  const last = SKEWER_PRICE_POINTS[SKEWER_PRICE_POINTS.length - 1];

  // Outside table bounds: extrapolate linearly using the nearest segment slope
  if (size < first.size) {
    const next = SKEWER_PRICE_POINTS[1];
    const slope = (next.amount - first.amount) / (next.size - first.size);
    return Math.max(0, Math.round((first.amount + (size - first.size) * slope) * 100) / 100);
  }
  if (size > last.size) {
    const prev = SKEWER_PRICE_POINTS[SKEWER_PRICE_POINTS.length - 2];
    const slope = (last.amount - prev.amount) / (last.size - prev.size);
    return Math.max(0, Math.round((last.amount + (size - last.size) * slope) * 100) / 100);
  }

  // Within bounds: linear interpolation between adjacent points (e.g. 52.5->4150, 57.5->4500, 62.5->4850, 67.5->5150)
  for (let i = 0; i < SKEWER_PRICE_POINTS.length - 1; i++) {
    const low = SKEWER_PRICE_POINTS[i];
    const high = SKEWER_PRICE_POINTS[i + 1];
    if (size > low.size && size < high.size) {
      const ratio = (size - low.size) / (high.size - low.size);
      const interpolated = low.amount + ratio * (high.amount - low.amount);
      return Math.round(interpolated * 100) / 100;
    }
  }

  return "";
}

const DRAFT_STORAGE_KEY = "asl_skewer_bread_audit_drafts_v1";
const PREFS_STORAGE_KEY = "asl_skewer_bread_audit_prefs_v1";

interface SkewerBreadAuditPanelProps {
  initialMode: "day" | "range";
  initialSingleDate: string;
  initialFrom: string;
  initialTo: string;
  initialBranch: "الكل" | "القادسية" | "المروج";
  onShowToast: (msg: string) => void;
}

interface ComputedAuditRow {
  id: string;
  date: string;
  branch: "القادسية" | "المروج";
  actualCash: number;
  actualPos: number;
  actualTotal: number;
  hasSalesRecord: boolean;
  entry: SkewerAuditEntry;
  turkishLargeVal: number;
  turkishSmallVal: number;
  samouliVal: number;
  italianVal: number;
  breadValue: number;
  hasExpected: boolean;
  expectedAmountNum: number;
  expectedAfterBread: number;
  variance: number;
  isDirty: boolean;
  isSavedOnServer: boolean;
}

function makeEmptyEntry(date: string, branch: "القادسية" | "المروج"): SkewerAuditEntry {
  return {
    id: `${branch}-${date}`,
    date,
    branch,
    skewerSize: "",
    expectedAmount: "",
    turkishLarge: 0,
    turkishSmall: 0,
    samouli: 0,
    italian: 0,
    notes: "",
  };
}

function parseNonNeg(value: string): number {
  const num = parseFloat(value);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function parseOptionalNonNeg(value: string): number | "" {
  if (value.trim() === "") return "";
  const num = parseFloat(value);
  return Number.isFinite(num) && num >= 0 ? num : "";
}

function formatSar(val: number): string {
  return val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildDateList(from: string, to: string): string[] {
  if (!from || !to) return [];
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return [];
  const dates: string[] = [];
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 180) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, "0");
    const d = String(cur.getDate()).padStart(2, "0");
    dates.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return dates;
}

function loadLocalDrafts(): Record<string, SkewerAuditEntry> {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalDrafts(map: Record<string, SkewerAuditEntry>): void {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default function SkewerBreadAuditPanel({
  initialMode,
  initialSingleDate,
  initialFrom,
  initialTo,
  initialBranch,
  onShowToast,
}: SkewerBreadAuditPanelProps) {
  const savedPrefs = useMemo(() => {
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, []);

  const [mode, setMode] = useState<"day" | "range">(savedPrefs?.mode || initialMode);
  const [singleDate, setSingleDate] = useState<string>(savedPrefs?.singleDate || initialSingleDate);
  const [fromDate, setFromDate] = useState<string>(savedPrefs?.fromDate || initialFrom);
  const [toDate, setToDate] = useState<string>(savedPrefs?.toDate || initialTo);
  const [branch, setBranch] = useState<"الكل" | "القادسية" | "المروج">(savedPrefs?.branch || initialBranch);

  const [salesDays, setSalesDays] = useState<DailyEntry[]>([]);
  const [serverSavedMap, setServerSavedMap] = useState<Record<string, SkewerAuditEntry>>({});
  const [draftMap, setDraftMap] = useState<Record<string, SkewerAuditEntry>>(() => loadLocalDrafts());
  const [dirtyIds, setDirtyIds] = useState<Record<string, boolean>>({});

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [includeEmptyDays, setIncludeEmptyDays] = useState<boolean>(false);
  const [officialReportOpen, setOfficialReportOpen] = useState<boolean>(false);

  const activeFrom = mode === "day" ? singleDate : fromDate;
  const activeTo = mode === "day" ? singleDate : toDate;

  // Persist user's independent filter selection so returning later resumes seamlessly
  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({ mode, singleDate, fromDate, toDate, branch })
      );
    } catch {
      // Ignore storage errors
    }
  }, [mode, singleDate, fromDate, toDate, branch]);

  // Keep local drafts synced automatically whenever user edits values
  useEffect(() => {
    saveLocalDrafts(draftMap);
  }, [draftMap]);

  const loadData = useCallback(async (showFeedback = false) => {
    if (!activeFrom || !activeTo) {
      onShowToast("⚠️ يرجى تحديد التاريخ بشكل صحيح أولاً");
      return;
    }
    if (activeFrom > activeTo) {
      onShowToast("⚠️ تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية");
      return;
    }

    setLoading(true);
    try {
      const [resReport, resAuditsAll] = await Promise.all([
        fetch(`/api/reports?from=${activeFrom}&to=${activeTo}`),
        fetch(`/api/skewer-audits`),
      ]);

      if (resReport.ok) {
        const data = await resReport.json();
        const combined: DailyEntry[] = [
          ...(Array.isArray(data?.qData) ? data.qData : []),
          ...(Array.isArray(data?.mData) ? data.mData : []),
        ];
        setSalesDays(combined);
      }

      if (resAuditsAll.ok) {
        const audits: SkewerAuditEntry[] = await resAuditsAll.json();
        const map: Record<string, SkewerAuditEntry> = {};
        if (Array.isArray(audits)) {
          audits.forEach((a) => {
            if (a && a.id) map[a.id] = a;
          });
        }
        setServerSavedMap(map);
      }

      if (showFeedback) {
        onShowToast("✅ تم تحديث المبيعات وسجلات المطابقة المحفوظة بنجاح");
      }
    } catch (err) {
      console.error("Failed loading skewer audit data:", err);
      onShowToast("❌ تعذر تحميل بيانات المبيعات أو السجلات المحفوظة");
    } finally {
      setLoading(false);
    }
  }, [activeFrom, activeTo, onShowToast]);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Build rows for selected period + branch
  const rows: ComputedAuditRow[] = useMemo(() => {
    const branches: ("القادسية" | "المروج")[] =
      branch === "الكل" ? ["القادسية", "المروج"] : [branch];

    const salesIndex = new Map<string, DailyEntry>();
    salesDays.forEach((d) => {
      if (d?.date && d?.branch) {
        salesIndex.set(`${d.branch}-${d.date}`, d);
      }
    });

    const targetKeys = new Set<string>();
    const datesInRange = buildDateList(activeFrom, activeTo);

    if (includeEmptyDays || mode === "day") {
      datesInRange.forEach((d) => {
        branches.forEach((b) => targetKeys.add(`${b}-${d}`));
      });
    } else {
      salesDays.forEach((d) => {
        if (
          branches.includes(d.branch) &&
          d.date >= activeFrom &&
          d.date <= activeTo
        ) {
          targetKeys.add(`${d.branch}-${d.date}`);
        }
      });
      Object.values(serverSavedMap).forEach((s) => {
        if (
          branches.includes(s.branch) &&
          s.date >= activeFrom &&
          s.date <= activeTo
        ) {
          targetKeys.add(s.id);
        }
      });
      Object.values(draftMap).forEach((dr) => {
        if (
          branches.includes(dr.branch) &&
          dr.date >= activeFrom &&
          dr.date <= activeTo
        ) {
          targetKeys.add(dr.id);
        }
      });
      // If range has zero sales/saved records, display all dates so user can still enter manually
      if (targetKeys.size === 0 && datesInRange.length <= 31) {
        datesInRange.forEach((d) => {
          branches.forEach((b) => targetKeys.add(`${b}-${d}`));
        });
      }
    }

    const result: ComputedAuditRow[] = [];
    targetKeys.forEach((id) => {
      const dashIdx = id.indexOf("-");
      const rowBranch = id.slice(0, dashIdx) as "القادسية" | "المروج";
      const rowDate = id.slice(dashIdx + 1);
      if (!rowDate || (rowBranch !== "القادسية" && rowBranch !== "المروج")) return;

      const sales = salesIndex.get(id);
      const actualCash = Number(sales?.cash_net || 0);
      const actualPos = Number(sales?.pos_net || 0);
      const actualTotal =
        sales && typeof sales.total_sales === "number" && sales.total_sales > 0
          ? sales.total_sales
          : actualCash + actualPos;

      const baseEntry =
        draftMap[id] || serverSavedMap[id] || makeEmptyEntry(rowDate, rowBranch);

      const turkishLargeVal = (baseEntry.turkishLarge || 0) * BREAD_PRICES.turkishLarge;
      const turkishSmallVal = (baseEntry.turkishSmall || 0) * BREAD_PRICES.turkishSmall;
      const samouliVal = (baseEntry.samouli || 0) * BREAD_PRICES.samouli;
      const italianVal = (baseEntry.italian || 0) * BREAD_PRICES.italian;
      const breadValue = turkishLargeVal + turkishSmallVal + samouliVal + italianVal;

      const hasExpected =
        baseEntry.expectedAmount !== "" &&
        baseEntry.expectedAmount !== null &&
        baseEntry.expectedAmount !== undefined &&
        Number(baseEntry.expectedAmount) > 0;
      const expectedAmountNum = hasExpected ? Number(baseEntry.expectedAmount) : 0;
      const expectedAfterBread = hasExpected ? expectedAmountNum - breadValue : 0;
      const variance = hasExpected ? actualTotal - expectedAfterBread : 0;

      result.push({
        id,
        date: rowDate,
        branch: rowBranch,
        actualCash,
        actualPos,
        actualTotal,
        hasSalesRecord: Boolean(sales),
        entry: baseEntry,
        turkishLargeVal,
        turkishSmallVal,
        samouliVal,
        italianVal,
        breadValue,
        hasExpected,
        expectedAmountNum,
        expectedAfterBread,
        variance,
        isDirty: Boolean(dirtyIds[id]),
        isSavedOnServer: Boolean(serverSavedMap[id]),
      });
    });

    return result.sort(
      (a, b) => b.date.localeCompare(a.date) || a.branch.localeCompare(b.branch)
    );
  }, [activeFrom, activeTo, branch, mode, salesDays, serverSavedMap, draftMap, dirtyIds, includeEmptyDays]);

  // Summary totals (variance & expected totals strictly aggregate configured rows so partial work is accurate)
  const totals = useMemo(() => {
    let actualCash = 0;
    let actualPos = 0;
    let actualTotal = 0;
    let actualForConfigured = 0;
    let expectedTotal = 0;
    let breadTotal = 0;
    let turkishLargeQty = 0;
    let turkishSmallQty = 0;
    let samouliQty = 0;
    let italianQty = 0;
    let expectedAfterBreadTotal = 0;
    let configuredCount = 0;
    let surplusCount = 0;
    let deficitCount = 0;
    let totalSkewerSize = 0;

    rows.forEach((r) => {
      actualCash += r.actualCash;
      actualPos += r.actualPos;
      actualTotal += r.actualTotal;
      breadTotal += r.breadValue;
      turkishLargeQty += r.entry.turkishLarge || 0;
      turkishSmallQty += r.entry.turkishSmall || 0;
      samouliQty += r.entry.samouli || 0;
      italianQty += r.entry.italian || 0;
      if (r.entry.skewerSize !== "" && Number(r.entry.skewerSize) > 0) {
        totalSkewerSize += Number(r.entry.skewerSize);
      }
      if (r.hasExpected) {
        configuredCount++;
        actualForConfigured += r.actualTotal;
        expectedTotal += r.expectedAmountNum;
        expectedAfterBreadTotal += r.expectedAfterBread;
        if (r.variance > 0.01) surplusCount++;
        else if (r.variance < -0.01) deficitCount++;
      }
    });

    const netVariance = configuredCount > 0 ? actualForConfigured - expectedAfterBreadTotal : 0;

    return {
      actualCash,
      actualPos,
      actualTotal,
      actualForConfigured,
      expectedTotal,
      breadTotal,
      turkishLargeQty,
      turkishSmallQty,
      samouliQty,
      italianQty,
      expectedAfterBreadTotal,
      configuredCount,
      surplusCount,
      deficitCount,
      netVariance,
      totalSkewerSize,
    };
  }, [rows]);

  // Unique saved dates for quick resume
  const savedHistoryList = useMemo(() => {
    const entries = Object.values(serverSavedMap);
    return entries.sort((a, b) => (b.updatedAt || b.date).localeCompare(a.updatedAt || a.date)).slice(0, 8);
  }, [serverSavedMap]);

  const dirtyRowsCount = useMemo(
    () => rows.filter((r) => r.isDirty).length,
    [rows]
  );

  const updateField = <K extends keyof SkewerAuditEntry>(
    row: ComputedAuditRow,
    field: K,
    value: SkewerAuditEntry[K]
  ) => {
    setDraftMap((prev) => ({
      ...prev,
      [row.id]: {
        ...(prev[row.id] || serverSavedMap[row.id] || makeEmptyEntry(row.date, row.branch)),
        [field]: value,
        updatedAt: new Date().toISOString(),
      },
    }));
    setDirtyIds((prev) => ({ ...prev, [row.id]: true }));
  };

  const handleSkewerSizeChange = (row: ComputedAuditRow, rawValue: string) => {
    const parsedSize = parseOptionalNonNeg(rawValue);
    const autoExpected = calculateExpectedSkewerAmount(parsedSize);
    setDraftMap((prev) => ({
      ...prev,
      [row.id]: {
        ...(prev[row.id] || serverSavedMap[row.id] || makeEmptyEntry(row.date, row.branch)),
        skewerSize: parsedSize,
        expectedAmount: autoExpected,
        updatedAt: new Date().toISOString(),
      },
    }));
    setDirtyIds((prev) => ({ ...prev, [row.id]: true }));
  };

  const handleSaveAll = async () => {
    const toSave = rows
      .filter((r) => {
        const hasAnyInput =
          r.isDirty ||
          r.hasExpected ||
          r.entry.skewerSize !== "" ||
          r.breadValue > 0 ||
          (r.entry.notes && r.entry.notes.trim() !== "");
        return hasAnyInput;
      })
      .map((r) => ({
        ...r.entry,
        id: r.id,
        date: r.date,
        branch: r.branch,
        updatedAt: new Date().toISOString(),
      }));

    if (toSave.length === 0) {
      onShowToast("⚠️ لا توجد بيانات مدخلة للحفظ حالياً");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/skewer-audits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: toSave }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || "فشل الحفظ");
      }

      const data = await res.json();
      const savedEntries: SkewerAuditEntry[] = Array.isArray(data.entries) ? data.entries : toSave;

      setServerSavedMap((prev) => {
        const next = { ...prev };
        savedEntries.forEach((e) => {
          next[e.id] = e;
        });
        return next;
      });

      setDirtyIds((prev) => {
        const next = { ...prev };
        savedEntries.forEach((e) => {
          delete next[e.id];
        });
        return next;
      });

      setDraftMap((prev) => {
        const next = { ...prev };
        savedEntries.forEach((e) => {
          delete next[e.id];
        });
        return next;
      });

      const nowTime = new Date().toLocaleTimeString("ar-SA", {
        hour: "2-digit",
        minute: "2-digit",
      });
      setLastSavedAt(nowTime);
      onShowToast(`💾 تم حفظ عملك بنجاح (${savedEntries.length} سجل) — يمكنك الإكمال لاحقاً`);
    } catch (err: any) {
      console.error("Save skewer audit error:", err);
      onShowToast(`❌ تعذر حفظ العمل: ${err?.message || "خطأ في الاتصال"}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRow = async (row: ComputedAuditRow) => {
    setSaving(true);
    try {
      const payload: SkewerAuditEntry = {
        ...row.entry,
        id: row.id,
        date: row.date,
        branch: row.branch,
        updatedAt: new Date().toISOString(),
      };
      const res = await fetch("/api/skewer-audits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("فشل حفظ السجل");
      const data = await res.json();
      const savedEntry = data.entries?.[0] || payload;

      setServerSavedMap((prev) => ({ ...prev, [row.id]: savedEntry }));
      setDirtyIds((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setDraftMap((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setLastSavedAt(
        new Date().toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })
      );
      onShowToast(`✅ تم حفظ مطابقة ${row.branch} (${row.date})`);
    } catch {
      onShowToast("❌ تعذر حفظ هذا اليوم");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRow = async (row: ComputedAuditRow) => {
    if (row.isSavedOnServer) {
      try {
        await fetch(`/api/skewer-audits/${encodeURIComponent(row.id)}`, {
          method: "DELETE",
        });
      } catch {
        // Still clear local state below
      }
    }
    setServerSavedMap((prev) => {
      const next = { ...prev };
      delete next[row.id];
      return next;
    });
    setDraftMap((prev) => {
      const next = { ...prev };
      delete next[row.id];
      return next;
    });
    setDirtyIds((prev) => {
      const next = { ...prev };
      delete next[row.id];
      return next;
    });
    onShowToast(`🗑️ تم تصفير مدخلات ${row.branch} (${row.date})`);
  };

  const applyQuickRange = (daysBack: number | "month") => {
    const today = new Date();
    const toStr = today.toISOString().split("T")[0];
    let fromStr = toStr;
    if (daysBack === "month") {
      fromStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
    } else {
      const start = new Date(today);
      start.setDate(start.getDate() - (daysBack - 1));
      fromStr = start.toISOString().split("T")[0];
    }
    setMode("range");
    setFromDate(fromStr);
    setToDate(toStr);
  };

  const handleResumeSaved = (entry: SkewerAuditEntry) => {
    setMode("day");
    setSingleDate(entry.date);
    setBranch(entry.branch);
    onShowToast(`📂 تم فتح السجل المحفوظ: ${entry.branch} (${entry.date})`);
  };

  // Export clean RTL Excel (.xlsx)
  const handleExportExcel = () => {
    if (rows.length === 0) {
      onShowToast("⚠️ لا توجد بيانات لتصديرها");
      return;
    }

    const sheetRows: (string | number)[][] = [
      ["مطاعم أصل الإسكندر - تقرير مطابقة السيخ والخبز المتبقي (العجز والفائض)"],
      [
        `الفترة: من ${activeFrom} إلى ${activeTo}`,
        "",
        `الفرع: ${branch === "الكل" ? "القادسية والمروج" : branch}`,
        "",
        `أسعار الخبز المعتمدة: تركي كبير 10 ر | تركي صغير 5 ر | صامولي 10 ر | إيطالي 18 ر`,
      ],
      [],
      [
        "التاريخ",
        "الفرع",
        "المبيعات كاش (ريال)",
        "المبيعات شبكة (ريال)",
        "إجمالي المبيعات الفعلي (ريال)",
        "حجم السيخ",
        "المبلغ المتوقع للسيخ (ريال)",
        "تركي كبير (عدد)",
        "تركي كبير (ريال)",
        "تركي صغير (عدد)",
        "تركي صغير (ريال)",
        "صامولي (عدد)",
        "صامولي (ريال)",
        "إيطالي (عدد)",
        "إيطالي (ريال)",
        "إجمالي خصم الخبز (ريال)",
        "المتوقع بعد خصم الخبز (ريال)",
        "العجز / الفائض (ريال)",
        "الحالة",
        "ملاحظات",
      ],
    ];

    rows.forEach((r) => {
      const status = !r.hasExpected
        ? "بانتظار الإدخال"
        : r.variance > 0.01
        ? "فائض"
        : r.variance < -0.01
        ? "عجز"
        : "مطابق";

      sheetRows.push([
        r.date,
        r.branch,
        Number(r.actualCash.toFixed(2)),
        Number(r.actualPos.toFixed(2)),
        Number(r.actualTotal.toFixed(2)),
        r.entry.skewerSize === "" ? "" : Number(r.entry.skewerSize),
        r.hasExpected ? Number(r.expectedAmountNum.toFixed(2)) : "",
        r.entry.turkishLarge || 0,
        Number(r.turkishLargeVal.toFixed(2)),
        r.entry.turkishSmall || 0,
        Number(r.turkishSmallVal.toFixed(2)),
        r.entry.samouli || 0,
        Number(r.samouliVal.toFixed(2)),
        r.entry.italian || 0,
        Number(r.italianVal.toFixed(2)),
        Number(r.breadValue.toFixed(2)),
        r.hasExpected ? Number(r.expectedAfterBread.toFixed(2)) : "",
        r.hasExpected ? Number(r.variance.toFixed(2)) : "",
        status,
        r.entry.notes || "",
      ]);
    });

    sheetRows.push([
      "الإجمالي",
      `${rows.length} سجل`,
      Number(totals.actualCash.toFixed(2)),
      Number(totals.actualPos.toFixed(2)),
      Number(totals.actualTotal.toFixed(2)),
      totals.totalSkewerSize > 0 ? Number(totals.totalSkewerSize.toFixed(2)) : "",
      Number(totals.expectedTotal.toFixed(2)),
      totals.turkishLargeQty,
      Number((totals.turkishLargeQty * BREAD_PRICES.turkishLarge).toFixed(2)),
      totals.turkishSmallQty,
      Number((totals.turkishSmallQty * BREAD_PRICES.turkishSmall).toFixed(2)),
      totals.samouliQty,
      Number((totals.samouliQty * BREAD_PRICES.samouli).toFixed(2)),
      totals.italianQty,
      Number((totals.italianQty * BREAD_PRICES.italian).toFixed(2)),
      Number(totals.breadTotal.toFixed(2)),
      Number(totals.expectedAfterBreadTotal.toFixed(2)),
      totals.configuredCount > 0 ? Number(totals.netVariance.toFixed(2)) : "",
      totals.configuredCount === 0
        ? "بانتظار الإدخال"
        : totals.netVariance > 0.01
        ? "فائض إجمالي"
        : totals.netVariance < -0.01
        ? "عجز إجمالي"
        : "مطابق",
      "",
    ]);

    const ws = XLSX.utils.aoa_to_sheet(sheetRows);
    ws["!views"] = [{ rightToLeft: true }];
    ws["!merges"] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 19 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 1 } },
      { s: { r: 1, c: 2 }, e: { r: 1, c: 3 } },
      { s: { r: 1, c: 4 }, e: { r: 1, c: 19 } },
    ];
    ws["!cols"] = [
      { wch: 12 }, { wch: 11 }, { wch: 14 }, { wch: 14 }, { wch: 16 },
      { wch: 10 }, { wch: 17 }, { wch: 11 }, { wch: 11 }, { wch: 11 },
      { wch: 11 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 },
      { wch: 15 }, { wch: 17 }, { wch: 15 }, { wch: 13 }, { wch: 24 },
    ];

    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, "مطابقة السيخ والخبز");
    XLSX.writeFile(wb, `مطابقة_السيخ_والخبز_${activeFrom}_إلى_${activeTo}.xlsx`);
    onShowToast("📊 تم تنزيل ملف Excel بنجاح");
  };

  // Export clean RTL PDF via hidden iframe (no window.open popup blocking, crisp Arabic shaping)
  const handleExportPdf = () => {
    if (rows.length === 0) {
      onShowToast("⚠️ لا توجد بيانات لتصديرها");
      return;
    }

    onShowToast("📄 جاري تجهيز ملف PDF للطباعة والحفظ...");

    const tableRowsHtml = rows
      .map((r) => {
        const statusText = !r.hasExpected
          ? "بانتظار الإدخال"
          : r.variance > 0.01
          ? `فائض (+${formatSar(r.variance)})`
          : r.variance < -0.01
          ? `عجز (${formatSar(r.variance)})`
          : "مطابق (0.00)";

        const statusClass = !r.hasExpected
          ? "muted"
          : r.variance > 0.01
          ? "surplus"
          : r.variance < -0.01
          ? "deficit"
          : "balanced";

        return `
          <tr>
            <td class="mono bold">${escapeHtml(r.date)}</td>
            <td class="bold">${escapeHtml(r.branch)}</td>
            <td class="mono">${formatSar(r.actualCash)}</td>
            <td class="mono">${formatSar(r.actualPos)}</td>
            <td class="mono bold">${formatSar(r.actualTotal)}</td>
            <td class="mono">${r.entry.skewerSize === "" ? "—" : escapeHtml(String(r.entry.skewerSize))}</td>
            <td class="mono bold">${r.hasExpected ? formatSar(r.expectedAmountNum) : "—"}</td>
            <td class="mono">${r.entry.turkishLarge || 0} <span class="sub">(${formatSar(r.turkishLargeVal)})</span></td>
            <td class="mono">${r.entry.turkishSmall || 0} <span class="sub">(${formatSar(r.turkishSmallVal)})</span></td>
            <td class="mono">${r.entry.samouli || 0} <span class="sub">(${formatSar(r.samouliVal)})</span></td>
            <td class="mono">${r.entry.italian || 0} <span class="sub">(${formatSar(r.italianVal)})</span></td>
            <td class="mono bold deficit-txt">${formatSar(r.breadValue)}</td>
            <td class="mono bold">${r.hasExpected ? formatSar(r.expectedAfterBread) : "—"}</td>
            <td class="mono bold ${statusClass}">${statusText}</td>
            <td>${escapeHtml(r.entry.notes || "")}</td>
          </tr>
        `;
      })
      .join("");

    const netStatusLabel =
      totals.configuredCount === 0
        ? "بانتظار الإدخال"
        : totals.netVariance > 0.01
        ? `فائض إجمالي (+${formatSar(totals.netVariance)} ر)`
        : totals.netVariance < -0.01
        ? `عجز إجمالي (${formatSar(totals.netVariance)} ر)`
        : "مطابق تماماً (0.00 ر)";

    const netClass =
      totals.configuredCount === 0
        ? "muted"
        : totals.netVariance > 0.01
        ? "surplus"
        : totals.netVariance < -0.01
        ? "deficit"
        : "balanced";

    const htmlDoc = `
      <!doctype html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <title>مطابقة السيخ والخبز المتبقي - ${escapeHtml(activeFrom)} إلى ${escapeHtml(activeTo)}</title>
        <style>
          * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          @page { size: A4 landscape; margin: 1cm; }
          body {
            font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
            direction: rtl;
            text-align: right;
            color: #0f172a;
            margin: 0;
            padding: 16px;
            font-size: 10px;
          }
          .header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 2px solid #0f172a;
            padding-bottom: 10px;
            margin-bottom: 12px;
          }
          .header h1 { margin: 0 0 3px 0; font-size: 16px; font-weight: 900; }
          .header p { margin: 0; font-size: 10px; color: #475569; font-weight: 600; }
          .prices-bar {
            background: #f8fafc;
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            padding: 6px 10px;
            margin-bottom: 10px;
            font-size: 9.5px;
            font-weight: 700;
            color: #334155;
            display: flex;
            justify-content: space-between;
          }
          .kpis {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 8px;
            margin-bottom: 12px;
          }
          .kpi {
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            padding: 8px;
            text-align: center;
            background: #f8fafc;
          }
          .kpi-label { font-size: 9px; color: #475569; font-weight: 700; }
          .kpi-val { font-size: 13px; font-weight: 900; margin-top: 3px; font-family: monospace; }
          table { width: 100%; border-collapse: collapse; font-size: 8.5px; }
          th {
            background: #0f172a !important;
            color: #fff !important;
            padding: 6px 4px;
            border: 1px solid #1e293b;
            font-weight: 800;
            text-align: center;
          }
          td {
            padding: 5px 4px;
            border: 1px solid #cbd5e1;
            text-align: center;
          }
          tr:nth-child(even) td { background: #f8fafc; }
          tfoot td {
            background: #e2e8f0 !important;
            font-weight: 900;
            border-top: 2px solid #0f172a;
          }
          .mono { font-family: ui-monospace, monospace; direction: ltr; unicode-bidi: embed; }
          .bold { font-weight: 800; }
          .sub { color: #64748b; font-size: 7.5px; display: block; }
          .surplus { color: #047857 !important; background: #ecfdf5 !important; }
          .deficit { color: #be123c !important; background: #fff1f2 !important; }
          .deficit-txt { color: #be123c !important; }
          .balanced { color: #1d4ed8 !important; background: #eff6ff !important; }
          .muted { color: #64748b; }
          .signatures {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 24px;
            margin-top: 24px;
            text-align: center;
            font-weight: 700;
            font-size: 9.5px;
          }
          .sig-line { border-bottom: 1px dashed #64748b; height: 26px; width: 80%; margin: 0 auto; }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <h1>مطاعم أصل الإسكندر — تقرير مطابقة السيخ والخبز المتبقي</h1>
            <p>الفترة من ${escapeHtml(activeFrom)} إلى ${escapeHtml(activeTo)} • الفرع: ${escapeHtml(branch === "الكل" ? "القادسية والمروج" : branch)}</p>
          </div>
          <div style="text-align: left; font-size: 9px; color: #475569;">
            <div>تاريخ الإصدار: ${new Date().toLocaleDateString("ar-SA")}</div>
            <div>الوقت: ${new Date().toLocaleTimeString("ar-SA")}</div>
          </div>
        </div>

        <div class="prices-bar">
          <span>تسعيرة الخبز المتبقي المعتمدة:</span>
          <span>تركي كبير: 10 ريال</span>
          <span>تركي صغير: 5 ريال</span>
          <span>صامولي: 10 ريال</span>
          <span>إيطالي: 18 ريال</span>
        </div>

        <div class="kpis">
          <div class="kpi">
            <div class="kpi-label">إجمالي المبيعات الفعلية (كاش + شبكة)</div>
            <div class="kpi-val">${formatSar(totals.actualTotal)} ر</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">إجمالي المتوقع للسيخ (قبل خصم الخبز)</div>
            <div class="kpi-val">${formatSar(totals.expectedTotal)} ر</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">إجمالي قيمة الخبز المتبقي المخصوم</div>
            <div class="kpi-val deficit-txt">-${formatSar(totals.breadTotal)} ر</div>
          </div>
          <div class="kpi ${netClass}">
            <div class="kpi-label">صافي العجز / الفائض (الأيام المكتملة: ${totals.configuredCount})</div>
            <div class="kpi-val">${netStatusLabel}</div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>التاريخ</th>
              <th>الفرع</th>
              <th>كاش</th>
              <th>شبكة</th>
              <th>الإجمالي الفعلي</th>
              <th>حجم السيخ</th>
              <th>المتوقع للسيخ</th>
              <th>تركي كبير (10)</th>
              <th>تركي صغير (5)</th>
              <th>صامولي (10)</th>
              <th>إيطالي (18)</th>
              <th>خصم الخبز</th>
              <th>المتوقع الصافي</th>
              <th>العجز / الفائض</th>
              <th>ملاحظات</th>
            </tr>
          </thead>
          <tbody>
            ${tableRowsHtml}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="2">الإجمالي (${rows.length} سجل)</td>
              <td class="mono">${formatSar(totals.actualCash)}</td>
              <td class="mono">${formatSar(totals.actualPos)}</td>
              <td class="mono">${formatSar(totals.actualTotal)}</td>
              <td class="mono">${totals.totalSkewerSize > 0 ? formatSar(totals.totalSkewerSize) : "—"}</td>
              <td class="mono">${formatSar(totals.expectedTotal)}</td>
              <td class="mono">${totals.turkishLargeQty} (${formatSar(totals.turkishLargeQty * 10)})</td>
              <td class="mono">${totals.turkishSmallQty} (${formatSar(totals.turkishSmallQty * 5)})</td>
              <td class="mono">${totals.samouliQty} (${formatSar(totals.samouliQty * 10)})</td>
              <td class="mono">${totals.italianQty} (${formatSar(totals.italianQty * 18)})</td>
              <td class="mono deficit-txt">${formatSar(totals.breadTotal)}</td>
              <td class="mono">${formatSar(totals.expectedAfterBreadTotal)}</td>
              <td class="mono ${netClass}">${netStatusLabel}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>

        <div class="signatures">
          <div><div>إعداد المحاسب</div><div class="sig-line"></div></div>
          <div><div>مراجعة مشرف الفرع</div><div class="sig-line"></div></div>
          <div><div>اعتماد الإدارة</div><div class="sig-line"></div></div>
        </div>
      </body>
      </html>
    `;

    // Use a hidden iframe instead of window.open so PDF export works reliably inside iframes
    const oldFrame = document.getElementById("skewer-audit-print-frame");
    if (oldFrame) oldFrame.remove();

    const iframe = document.createElement("iframe");
    iframe.id = "skewer-audit-print-frame";
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const frameDoc = iframe.contentWindow?.document;
    if (!frameDoc || !iframe.contentWindow) {
      iframe.remove();
      onShowToast("❌ تعذر فتح معاينة الطباعة لملف PDF");
      return;
    }

    frameDoc.open();
    frameDoc.write(htmlDoc);
    frameDoc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        onShowToast("❌ تعذر بدء الطباعة تلقائياً");
      }
      setTimeout(() => iframe.remove(), 2000);
    }, 350);
  };

  return (
    <div className="space-y-5 text-right">
      {/* Header & Independent Controls */}
      <div className="bg-slate-50/90 border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="space-y-1">
            <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Scale className="w-4 h-4 text-amber-600" />
              مطابقة مبيعات اليوم مع حجم السيخ والخبز المتبقي (العجز والفائض)
            </h4>
            <p className="text-[11px] text-slate-500 font-medium">
              حدد يوماً واحداً أو مدى زمنياً لجلب إجمالي الكاش والشبكة تلقائياً، ثم أدخل حجم السيخ والمبلغ المتوقع ومتبقي الخبز لحساب العجز أو الفائض وحفظ عملك لإكماله لاحقاً.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSaveAll}
              disabled={saving}
              className={`px-3.5 py-2 rounded-lg text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs ${
                dirtyRowsCount > 0
                  ? "bg-amber-600 hover:bg-amber-700 text-white"
                  : "bg-indigo-900 hover:bg-indigo-800 text-white"
              } disabled:opacity-60`}
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "جاري الحفظ..." : dirtyRowsCount > 0 ? `حفظ العمل (${dirtyRowsCount} تعديل)` : "حفظ العمل"}
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="px-3.5 py-2 rounded-lg text-xs font-extrabold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              تنزيل Excel
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              className="px-3.5 py-2 rounded-lg text-xs font-extrabold bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <FileDown className="w-3.5 h-3.5" />
              تنزيل PDF
            </button>
            <button
              type="button"
              onClick={() => setOfficialReportOpen(true)}
              className="px-3.5 py-2 rounded-lg text-xs font-extrabold bg-slate-900 hover:bg-slate-800 text-amber-300 border border-slate-900 flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs"
            >
              <FileCheck2 className="w-3.5 h-3.5" />
              تقرير رسمي للعجز
            </button>
          </div>
        </div>

        {/* Independent Date / Range / Branch selector */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-[10px] font-bold text-slate-600 mb-1">نمط التحديد</label>
            <div className="grid grid-cols-2 bg-white border border-slate-200 rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => setMode("day")}
                className={`py-1.5 text-[11px] font-bold rounded-md cursor-pointer transition-colors ${
                  mode === "day" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                يوم واحد
              </button>
              <button
                type="button"
                onClick={() => setMode("range")}
                className={`py-1.5 text-[11px] font-bold rounded-md cursor-pointer transition-colors ${
                  mode === "range" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                مدى زمني
              </button>
            </div>
          </div>

          {mode === "day" ? (
            <div className="md:col-span-3">
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                <Calendar className="w-3 h-3 inline ml-1" /> اليوم المحدد
              </label>
              <input
                type="date"
                value={singleDate}
                onChange={(e) => setSingleDate(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          ) : (
            <>
              <div className="md:col-span-2">
                <label className="block text-[10px] font-bold text-slate-600 mb-1">من تاريخ</label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[10px] font-bold text-slate-600 mb-1">إلى تاريخ</label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </>
          )}

          <div className={mode === "day" ? "md:col-span-2" : "md:col-span-2"}>
            <label className="block text-[10px] font-bold text-slate-600 mb-1">الفرع</label>
            <select
              value={branch}
              onChange={(e) => setBranch(e.target.value as "الكل" | "القادسية" | "المروج")}
              className="w-full px-3 py-1.5 text-xs font-bold bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="الكل">كل الفروع</option>
              <option value="القادسية">فرع القادسية</option>
              <option value="المروج">فرع المروج</option>
            </select>
          </div>

          <div className={mode === "day" ? "md:col-span-5 flex flex-wrap items-center gap-2" : "md:col-span-4 flex flex-wrap items-center gap-2"}>
            <button
              type="button"
              onClick={() => applyQuickRange(7)}
              className="px-2.5 py-1.5 text-[11px] font-bold bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer text-slate-700"
            >
              آخر 7 أيام
            </button>
            <button
              type="button"
              onClick={() => applyQuickRange("month")}
              className="px-2.5 py-1.5 text-[11px] font-bold bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer text-slate-700"
            >
              هذا الشهر
            </button>
            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={loading}
              className="px-3 py-1.5 text-[11px] font-bold bg-white hover:bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-lg cursor-pointer flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
              تحديث المبيعات
            </button>
            {mode === "range" && (
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer select-none mr-auto">
                <input
                  type="checkbox"
                  checked={includeEmptyDays}
                  onChange={(e) => setIncludeEmptyDays(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                إظهار الأيام بدون مبيعات
              </label>
            )}
          </div>
        </div>

        {/* Unit Prices & Save Status Strip */}
        <div className="space-y-2 pt-2 border-t border-slate-200/80 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-bold text-slate-700">
              <span className="text-slate-500">تسعيرة الخبز المتبقي:</span>
              <span>تركي كبير: <strong className="text-indigo-800 font-mono">10 ر</strong></span>
              <span>تركي صغير: <strong className="text-indigo-800 font-mono">5 ر</strong></span>
              <span>صامولي: <strong className="text-indigo-800 font-mono">10 ر</strong></span>
              <span>إيطالي: <strong className="text-indigo-800 font-mono">18 ر</strong></span>
            </div>
            <div className="flex items-center gap-2 text-[10.5px] font-semibold">
              {dirtyRowsCount > 0 ? (
                <span className="text-amber-700 flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" /> توجد {dirtyRowsCount} تعديلات غير محفوظة على الخادم (محفوظة مؤقتاً بالمتصفح)
                </span>
              ) : lastSavedAt ? (
                <span className="text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> آخر حفظ: {lastSavedAt}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-bold text-slate-700 bg-white/80 border border-slate-200/80 rounded-lg px-3 py-1.5 text-[10.5px]">
            <span className="text-amber-700">تسعيرة السيخ التلقائية:</span>
            <span className="font-mono">50 → <strong className="text-indigo-800">4000</strong></span>
            <span className="font-mono">55 → <strong className="text-indigo-800">4300</strong></span>
            <span className="font-mono">60 → <strong className="text-indigo-800">4700</strong></span>
            <span className="font-mono">65 → <strong className="text-indigo-800">5000</strong></span>
            <span className="font-mono">70 → <strong className="text-indigo-800">5300</strong></span>
            <span className="text-slate-500 font-medium">(الكسور مثل 52.5 و57.5 و62.5 و67.5 تُحسب تلقائياً)</span>
          </div>
        </div>

        <datalist id="skewer-size-presets">
          <option value="50" />
          <option value="52.5" />
          <option value="55" />
          <option value="57.5" />
          <option value="60" />
          <option value="62.5" />
          <option value="65" />
          <option value="67.5" />
          <option value="70" />
        </datalist>

        {/* Quick Resume Saved Records */}
        {savedHistoryList.length > 0 && (
          <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] font-bold text-slate-600 flex items-center gap-1 ml-1">
              <BookmarkCheck className="w-3.5 h-3.5 text-emerald-600" />
              سجلات محفوظة (اضغط لإكمالها):
            </span>
            {savedHistoryList.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => handleResumeSaved(entry)}
                className="px-2 py-0.5 text-[10px] font-bold bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-800 border border-slate-200 rounded-md cursor-pointer font-mono transition-colors"
              >
                {entry.date} • {entry.branch}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4">
          <div className="text-[11px] font-bold text-emerald-700">إجمالي المبيعات الفعلية (كاش + شبكة)</div>
          <div className="text-xl font-black text-emerald-950 font-mono mt-1">{formatSar(totals.actualTotal)} ر</div>
          <div className="text-[10px] text-emerald-700/80 font-mono mt-1">
            كاش: {formatSar(totals.actualCash)} | شبكة: {formatSar(totals.actualPos)}
          </div>
        </div>

        <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4">
          <div className="text-[11px] font-bold text-indigo-700">إجمالي المبلغ المتوقع للسيخ</div>
          <div className="text-xl font-black text-indigo-950 font-mono mt-1">{formatSar(totals.expectedTotal)} ر</div>
          <div className="text-[10px] text-indigo-700/80 mt-1 font-medium">
            عدد الأيام المُدخلة: {totals.configuredCount} من {rows.length}
          </div>
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <div className="text-[11px] font-bold text-amber-800">إجمالي خصم الخبز المتبقي</div>
          <div className="text-xl font-black text-amber-950 font-mono mt-1">-{formatSar(totals.breadTotal)} ر</div>
          <div className="text-[10px] text-amber-800/80 mt-1 font-medium">
            المتوقع بعد الخصم: <span className="font-mono font-bold">{formatSar(totals.expectedAfterBreadTotal)} ر</span>
          </div>
        </div>

        <div
          className={`rounded-xl p-4 border ${
            totals.configuredCount === 0
              ? "bg-slate-50 border-slate-200"
              : totals.netVariance > 0.01
              ? "bg-emerald-100/70 border-emerald-300"
              : totals.netVariance < -0.01
              ? "bg-rose-50 border-rose-300"
              : "bg-blue-50 border-blue-200"
          }`}
        >
          <div
            className={`text-[11px] font-bold flex items-center gap-1 ${
              totals.configuredCount === 0
                ? "text-slate-600"
                : totals.netVariance > 0.01
                ? "text-emerald-800"
                : totals.netVariance < -0.01
                ? "text-rose-800"
                : "text-blue-800"
            }`}
          >
            {totals.configuredCount === 0 ? (
              "صافي العجز / الفائض"
            ) : totals.netVariance > 0.01 ? (
              <><CheckCircle2 className="w-3.5 h-3.5" /> صافي الفائض الإجمالي</>
            ) : totals.netVariance < -0.01 ? (
              <><AlertCircle className="w-3.5 h-3.5" /> صافي العجز الإجمالي</>
            ) : (
              "الحالة: مطابق تماماً"
            )}
          </div>
          <div
            className={`text-xl font-black font-mono mt-1 ${
              totals.configuredCount === 0
                ? "text-slate-500"
                : totals.netVariance > 0.01
                ? "text-emerald-900"
                : totals.netVariance < -0.01
                ? "text-rose-900"
                : "text-blue-900"
            }`}
          >
            {totals.configuredCount === 0
              ? "بانتظار الإدخال"
              : `${totals.netVariance > 0 ? "+" : ""}${formatSar(totals.netVariance)} ر`}
          </div>
          {totals.configuredCount > 0 && (
            <div className="text-[10px] text-slate-600 mt-1 font-medium">
              فائض: {totals.surplusCount} يوم • عجز: {totals.deficitCount} يوم
            </div>
          )}
        </div>
      </div>

      {/* Main Editable Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 shadow-xs bg-white">
        <table className="w-full text-xs text-right border-collapse">
          <thead>
            <tr className="bg-slate-900 text-slate-100 font-extrabold whitespace-nowrap">
              <th className="p-2.5 border border-slate-800">التاريخ / الفرع</th>
              <th className="p-2.5 border border-slate-800 text-center">إجمالي المبيعات (كاش + شبكة)</th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[90px]">حجم السيخ</th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[115px]">المبلغ المتوقع للسيخ</th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[88px]">تركي كبير<span className="block text-[9px] font-normal text-amber-300">10 ر / حبة</span></th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[88px]">تركي صغير<span className="block text-[9px] font-normal text-amber-300">5 ر / حبة</span></th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[82px]">صامولي<span className="block text-[9px] font-normal text-amber-300">10 ر / حبة</span></th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[82px]">إيطالي<span className="block text-[9px] font-normal text-amber-300">18 ر / حبة</span></th>
              <th className="p-2.5 border border-slate-800 text-center">خصم الخبز</th>
              <th className="p-2.5 border border-slate-800 text-center">المتوقع بعد الخصم</th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[125px]">العجز / الفائض</th>
              <th className="p-2.5 border border-slate-800 text-center min-w-[130px]">ملاحظات</th>
              <th className="p-2.5 border border-slate-800 text-center">إجراء</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={13} className="p-10 text-center text-slate-400 font-bold">
                  {loading
                    ? "جاري تحميل بيانات المبيعات..."
                    : "لا توجد بيانات مبيعات لهذا النطاق. فعّل خيار «إظهار الأيام بدون مبيعات» أو اختر يوماً آخر."}
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr
                  key={r.id}
                  className={`transition-colors ${
                    r.isDirty ? "bg-amber-50/40" : "hover:bg-slate-50"
                  }`}
                >
                  {/* Date & Branch */}
                  <td className="p-2.5 border border-slate-200 whitespace-nowrap">
                    <div className="font-mono font-extrabold text-slate-900">{r.date}</div>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                          r.branch === "القادسية"
                            ? "bg-indigo-50 text-indigo-800 border-indigo-200"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {r.branch}
                      </span>
                      {r.isSavedOnServer && !r.isDirty && (
                        <span className="text-[9px] text-emerald-700 font-bold" title="محفوظ على الخادم">
                          محفوظ
                        </span>
                      )}
                      {r.isDirty && (
                        <span className="text-[9px] text-amber-700 font-bold" title="تعديل غير محفوظ">
                          معدّل
                        </span>
                      )}
                    </div>
                  </td>

                  {/* Actual Sales */}
                  <td className="p-2.5 border border-slate-200 text-center whitespace-nowrap">
                    <div className="font-mono font-black text-emerald-800 text-xs">
                      {formatSar(r.actualTotal)} ر
                    </div>
                    <div className="text-[9.5px] text-slate-500 font-mono mt-0.5">
                      كاش: {formatSar(r.actualCash)} | شبكة: {formatSar(r.actualPos)}
                    </div>
                    {!r.hasSalesRecord && (
                      <div className="text-[9px] text-slate-400">لا يوجد إدخال يومية</div>
                    )}
                  </td>

                  {/* Skewer Size */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      list="skewer-size-presets"
                      placeholder="50 - 70"
                      value={r.entry.skewerSize}
                      onChange={(e) => handleSkewerSizeChange(r, e.target.value)}
                      className="w-full px-2 py-1.5 text-center font-mono font-bold text-slate-800 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </td>

                  {/* Expected Amount */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      placeholder="المتوقع بالريال"
                      value={r.entry.expectedAmount}
                      onChange={(e) =>
                        updateField(r, "expectedAmount", parseOptionalNonNeg(e.target.value))
                      }
                      className="w-full px-2 py-1.5 text-center font-mono font-bold text-indigo-900 bg-indigo-50/40 border border-indigo-200 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </td>

                  {/* Turkish Large (10 SAR) */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={r.entry.turkishLarge || ""}
                      placeholder="0"
                      onChange={(e) =>
                        updateField(r, "turkishLarge", parseNonNeg(e.target.value))
                      }
                      className="w-full px-1.5 py-1 text-center font-mono font-bold bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="text-[9.5px] font-mono text-slate-500 text-center mt-0.5">
                      {formatSar(r.turkishLargeVal)} ر
                    </div>
                  </td>

                  {/* Turkish Small (5 SAR) */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={r.entry.turkishSmall || ""}
                      placeholder="0"
                      onChange={(e) =>
                        updateField(r, "turkishSmall", parseNonNeg(e.target.value))
                      }
                      className="w-full px-1.5 py-1 text-center font-mono font-bold bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="text-[9.5px] font-mono text-slate-500 text-center mt-0.5">
                      {formatSar(r.turkishSmallVal)} ر
                    </div>
                  </td>

                  {/* Samouli (10 SAR) */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={r.entry.samouli || ""}
                      placeholder="0"
                      onChange={(e) =>
                        updateField(r, "samouli", parseNonNeg(e.target.value))
                      }
                      className="w-full px-1.5 py-1 text-center font-mono font-bold bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="text-[9.5px] font-mono text-slate-500 text-center mt-0.5">
                      {formatSar(r.samouliVal)} ر
                    </div>
                  </td>

                  {/* Italian (18 SAR) */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={r.entry.italian || ""}
                      placeholder="0"
                      onChange={(e) =>
                        updateField(r, "italian", parseNonNeg(e.target.value))
                      }
                      className="w-full px-1.5 py-1 text-center font-mono font-bold bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="text-[9.5px] font-mono text-slate-500 text-center mt-0.5">
                      {formatSar(r.italianVal)} ر
                    </div>
                  </td>

                  {/* Total Bread Deduction */}
                  <td className="p-2.5 border border-slate-200 text-center font-mono font-bold text-rose-700 whitespace-nowrap bg-rose-50/30">
                    -{formatSar(r.breadValue)} ر
                  </td>

                  {/* Expected After Bread */}
                  <td className="p-2.5 border border-slate-200 text-center font-mono font-extrabold text-indigo-950 whitespace-nowrap bg-indigo-50/25">
                    {r.hasExpected ? `${formatSar(r.expectedAfterBread)} ر` : "—"}
                  </td>

                  {/* Variance (Surplus / Deficit) */}
                  <td
                    className={`p-2 border border-slate-200 text-center whitespace-nowrap ${
                      !r.hasExpected
                        ? "text-slate-400"
                        : r.variance > 0.01
                        ? "bg-emerald-50 text-emerald-800"
                        : r.variance < -0.01
                        ? "bg-rose-50 text-rose-800"
                        : "bg-blue-50 text-blue-800"
                    }`}
                  >
                    {!r.hasExpected ? (
                      <span className="text-[10.5px] font-semibold">بانتظار الإدخال</span>
                    ) : r.variance > 0.01 ? (
                      <div>
                        <div className="font-mono font-black">+{formatSar(r.variance)} ر</div>
                        <div className="text-[9.5px] font-bold">فائض</div>
                      </div>
                    ) : r.variance < -0.01 ? (
                      <div>
                        <div className="font-mono font-black">{formatSar(r.variance)} ر</div>
                        <div className="text-[9.5px] font-bold">عجز</div>
                      </div>
                    ) : (
                      <div>
                        <div className="font-mono font-black">0.00 ر</div>
                        <div className="text-[9.5px] font-bold">مطابق</div>
                      </div>
                    )}
                  </td>

                  {/* Notes */}
                  <td className="p-1.5 border border-slate-200">
                    <input
                      type="text"
                      value={r.entry.notes || ""}
                      placeholder="ملاحظة..."
                      onChange={(e) => updateField(r, "notes", e.target.value)}
                      className="w-full px-2 py-1 text-[11px] bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    />
                  </td>

                  {/* Quick row actions */}
                  <td className="p-1.5 border border-slate-200 text-center whitespace-nowrap">
                    <div className="flex items-center justify-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleSaveRow(r)}
                        disabled={saving}
                        title="حفظ هذا اليوم"
                        className="p-1.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 cursor-pointer transition-colors"
                      >
                        <Save className="w-3.5 h-3.5" />
                      </button>
                      {(r.isSavedOnServer || r.isDirty || r.hasExpected || r.breadValue > 0) && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(r)}
                          title="مسح وتصفير هذا السجل"
                          className="p-1.5 rounded-md bg-slate-100 hover:bg-rose-100 text-slate-500 hover:text-rose-700 cursor-pointer transition-colors"
                        >
                          {r.isSavedOnServer ? (
                            <Trash2 className="w-3.5 h-3.5" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>

          {rows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-100 font-black text-slate-900 border-t-2 border-slate-300 whitespace-nowrap">
                <td className="p-2.5 border border-slate-200">
                  الإجمالي ({rows.length} سجل)
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono text-emerald-900">
                  <div>{formatSar(totals.actualTotal)} ر</div>
                  <div className="text-[9px] font-medium text-slate-600">
                    كاش: {formatSar(totals.actualCash)} | شبكة: {formatSar(totals.actualPos)}
                  </div>
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono">
                  {totals.totalSkewerSize > 0 ? formatSar(totals.totalSkewerSize) : "—"}
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono text-indigo-900">
                  {formatSar(totals.expectedTotal)} ر
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono">
                  {totals.turkishLargeQty}
                  <div className="text-[9px] text-slate-600">{formatSar(totals.turkishLargeQty * 10)} ر</div>
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono">
                  {totals.turkishSmallQty}
                  <div className="text-[9px] text-slate-600">{formatSar(totals.turkishSmallQty * 5)} ر</div>
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono">
                  {totals.samouliQty}
                  <div className="text-[9px] text-slate-600">{formatSar(totals.samouliQty * 10)} ر</div>
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono">
                  {totals.italianQty}
                  <div className="text-[9px] text-slate-600">{formatSar(totals.italianQty * 18)} ر</div>
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono text-rose-700">
                  -{formatSar(totals.breadTotal)} ر
                </td>
                <td className="p-2.5 border border-slate-200 text-center font-mono text-indigo-950">
                  {formatSar(totals.expectedAfterBreadTotal)} ر
                </td>
                <td
                  className={`p-2.5 border border-slate-200 text-center font-mono ${
                    totals.configuredCount === 0
                      ? "text-slate-500"
                      : totals.netVariance > 0.01
                      ? "text-emerald-800 bg-emerald-100/70"
                      : totals.netVariance < -0.01
                      ? "text-rose-800 bg-rose-100/70"
                      : "text-blue-800 bg-blue-100/70"
                  }`}
                >
                  {totals.configuredCount === 0
                    ? "—"
                    : `${totals.netVariance > 0 ? "+" : ""}${formatSar(totals.netVariance)} ر`}
                </td>
                <td colSpan={2} className="p-2.5 border border-slate-200 text-center text-[10px] text-slate-600 font-semibold">
                  معادلة الحساب: الفعلي − (المتوقع − الخبز)
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {officialReportOpen && (
        <OfficialDeficitReportModal
          rows={rows.map((r) => ({
            id: r.id,
            date: r.date,
            branch: r.branch,
            actualCash: r.actualCash,
            actualPos: r.actualPos,
            actualTotal: r.actualTotal,
            skewerSize: r.entry.skewerSize,
            expectedAmountNum: r.expectedAmountNum,
            breadValue: r.breadValue,
            expectedAfterBread: r.expectedAfterBread,
            variance: r.variance,
            hasExpected: r.hasExpected,
            notes: r.entry.notes,
          }))}
          activeFrom={activeFrom}
          activeTo={activeTo}
          branch={branch}
          onClose={() => setOfficialReportOpen(false)}
          onShowToast={onShowToast}
        />
      )}
    </div>
  );
}
