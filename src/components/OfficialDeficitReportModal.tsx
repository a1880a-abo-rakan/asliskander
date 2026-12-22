import React, { useEffect, useMemo, useState } from "react";
import { X, FileCheck2, Printer, CheckSquare, Square, AlertTriangle } from "lucide-react";

export interface OfficialDeficitRow {
  id: string;
  date: string;
  branch: "القادسية" | "المروج";
  actualCash: number;
  actualPos: number;
  actualTotal: number;
  skewerSize: number | "";
  expectedAmountNum: number;
  breadValue: number;
  expectedAfterBread: number;
  variance: number;
  hasExpected: boolean;
  notes?: string;
}

interface OfficialDeficitReportModalProps {
  rows: OfficialDeficitRow[];
  activeFrom: string;
  activeTo: string;
  branch: "الكل" | "القادسية" | "المروج";
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

const META_STORAGE_KEY = "asl_official_deficit_report_meta_v1";

function formatSar(val: number): string {
  return val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function todayIso(): string {
  return new Date().toISOString().split("T")[0];
}

function defaultRefNo(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `FIN-${y}${m}${day}`;
}

export default function OfficialDeficitReportModal({
  rows,
  activeFrom,
  activeTo,
  branch,
  onClose,
  onShowToast,
}: OfficialDeficitReportModalProps) {
  const savedMeta = useMemo(() => {
    try {
      const raw = localStorage.getItem(META_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }, []);

  const configuredRows = useMemo(
    () =>
      rows
        .filter((r) => r.hasExpected)
        .sort((a, b) => a.date.localeCompare(b.date) || a.branch.localeCompare(b.branch)),
    [rows]
  );

  const deficitRows = useMemo(
    () => configuredRows.filter((r) => r.variance < -0.01),
    [configuredRows]
  );

  const [restaurantName, setRestaurantName] = useState<string>(
    savedMeta.restaurantName || "مطاعم أصل الإسكندر"
  );
  const [crNumber, setCrNumber] = useState<string>(savedMeta.crNumber || "");
  const [recipientName, setRecipientName] = useState<string>(savedMeta.recipientName || "");
  const [reportTitle, setReportTitle] = useState<string>(
    savedMeta.reportTitle || "تقرير رسمي تفصيلي بالعجز المالي اليومي"
  );
  const [reportDate, setReportDate] = useState<string>(todayIso());
  const [refNumber, setRefNumber] = useState<string>(defaultRefNo());
  const [accountantName, setAccountantName] = useState<string>(savedMeta.accountantName || "");
  const [accountantTitle, setAccountantTitle] = useState<string>(
    savedMeta.accountantTitle || "مسؤول الحسابات"
  );
  const DEFAULT_INTRO_TEXT =
    "إشارةً إلى أعمال المراجعة والتدقيق المالي للسجلات اليومية للفروع، نرفع لجهتكم الموقرة هذا التقرير الرسمي المفصل بأيام العجز المالي ومقدار العجز لكل يوم وإجمالي العجز الكلي للفترة الموضحة أدناه:";

  const [introText, setIntroText] = useState<string>(() => {
    const oldDefault =
      "إشارةً إلى أعمال المراجعة والمطابقة المالية اليومية لمبيعات الفروع مقارنةً بحجم السيخ المعتمد وبعد خصم قيمة الخبز المتبقي، نرفع لجهتكم الموقرة هذا التقرير الرسمي المفصل بمقدار العجز لكل يوم وإجمالي العجز الكلي للفترة الموضحة أدناه:";
    if (!savedMeta.introText || savedMeta.introText === oldDefault) {
      return DEFAULT_INTRO_TEXT;
    }
    return savedMeta.introText;
  });

  // Default selection: strictly deficit days
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    deficitRows.forEach((r) => {
      initial[r.id] = true;
    });
    return initial;
  });

  useEffect(() => {
    try {
      localStorage.setItem(
        META_STORAGE_KEY,
        JSON.stringify({
          restaurantName,
          crNumber,
          recipientName,
          reportTitle,
          accountantName,
          accountantTitle,
          introText,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [restaurantName, crNumber, recipientName, reportTitle, accountantName, accountantTitle, introText]);

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectAllDeficits = () => {
    const next: Record<string, boolean> = {};
    deficitRows.forEach((r) => {
      next[r.id] = true;
    });
    setSelectedIds(next);
  };

  const clearSelection = () => setSelectedIds({});

  const selectedRows = useMemo(
    () => deficitRows.filter((r) => selectedIds[r.id]),
    [deficitRows, selectedIds]
  );

  const summary = useMemo(() => {
    let totalDeficitAbs = 0;
    selectedRows.forEach((r) => {
      totalDeficitAbs += Math.abs(r.variance);
    });

    const minDate = selectedRows.length > 0 ? selectedRows[0].date : activeFrom;
    const maxDate = selectedRows.length > 0 ? selectedRows[selectedRows.length - 1].date : activeTo;

    return {
      totalDeficitAbs,
      deficitDaysCount: selectedRows.length,
      minDate,
      maxDate,
    };
  }, [selectedRows, activeFrom, activeTo]);

  const handleGenerateOfficialPdf = () => {
    if (selectedRows.length === 0) {
      onShowToast("⚠️ يرجى تحديد يوم واحد على الأقل لإصدار التقرير الرسمي");
      return;
    }

    const effectiveRecipient = recipientName.trim() || "السادة / الجهة المعنية المحترمين";
    const effectiveRestaurant = restaurantName.trim() || "مطاعم أصل الإسكندر";
    const effectiveBranchLabel =
      branch === "الكل" ? "فرع القادسية وفرع المروج" : `فرع ${branch}`;

    const rowsHtml = selectedRows
      .map((r, idx) => {
        return `
          <tr>
            <td>${idx + 1}</td>
            <td class="mono bold">${escapeHtml(r.date)}</td>
            <td class="bold">${escapeHtml(r.branch)}</td>
            <td class="mono bold badge-deficit">${formatSar(Math.abs(r.variance))} ر</td>
            <td class="note-cell">${escapeHtml(r.notes || "—")}</td>
          </tr>
        `;
      })
      .join("");

    const docHtml = `
      <!doctype html>
      <html lang="ar" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <title>${escapeHtml(reportTitle)} - ${escapeHtml(effectiveRestaurant)}</title>
        <style>
          * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          @page { size: A4 portrait; margin: 1.2cm; }
          html, body {
            margin: 0;
            padding: 0;
            background: #ffffff;
            color: #0f172a;
            font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
            direction: rtl;
            text-align: right;
            font-size: 11px;
            line-height: 1.55;
          }
          .page-frame {
            border: 2px solid #1e293b;
            padding: 18px 22px;
            min-height: 26.8cm;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            position: relative;
          }
          .letterhead {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            border-bottom: 3px double #1e293b;
            padding-bottom: 12px;
            margin-bottom: 16px;
          }
          .brand-name {
            font-size: 20px;
            font-weight: 900;
            color: #0f172a;
            margin: 0 0 3px 0;
          }
          .brand-sub {
            font-size: 10.5px;
            font-weight: 700;
            color: #475569;
            margin: 0;
          }
          .doc-meta {
            text-align: left;
            font-size: 10px;
            color: #334155;
            font-weight: 600;
            line-height: 1.7;
          }
          .doc-meta strong { color: #0f172a; }
          .title-box {
            text-align: center;
            background: #f8fafc !important;
            border: 1.5px solid #cbd5e1;
            border-radius: 6px;
            padding: 9px 14px;
            margin-bottom: 14px;
          }
          .title-box h2 {
            margin: 0;
            font-size: 15px;
            font-weight: 900;
            color: #0f172a;
          }
          .title-box .period {
            margin-top: 3px;
            font-size: 10px;
            font-weight: 700;
            color: #475569;
          }
          .recipient-block {
            margin-bottom: 12px;
            font-size: 12px;
            font-weight: 800;
            color: #0f172a;
            padding: 8px 12px;
            background: #f1f5f9 !important;
            border-right: 4px solid #0f172a;
          }
          .recipient-label {
            font-size: 9.5px;
            font-weight: 700;
            color: #475569;
            display: block;
            margin-bottom: 2px;
          }
          .intro-text {
            font-size: 11px;
            color: #1e293b;
            margin: 0 0 14px 0;
            text-align: justify;
            font-weight: 500;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-bottom: 14px;
            font-size: 9.5px;
          }
          th {
            background: #0f172a !important;
            color: #ffffff !important;
            padding: 7px 5px;
            border: 1px solid #0f172a;
            font-weight: 800;
            text-align: center;
          }
          td {
            padding: 6px 5px;
            border: 1px solid #94a3b8;
            text-align: center;
            color: #0f172a;
          }
          tr:nth-child(even) td { background: #f8fafc !important; }
          tfoot td {
            background: #e2e8f0 !important;
            font-weight: 900;
            border-top: 2px solid #0f172a;
            padding: 7px 5px;
          }
          .mono { font-family: ui-monospace, monospace; direction: ltr; unicode-bidi: embed; }
          .bold { font-weight: 800; }
          .note-cell { font-size: 8.5px; color: #334155; max-width: 110px; }
          .badge-deficit { color: #9f1239 !important; font-weight: 900; }
          .badge-surplus { color: #065f46 !important; font-weight: 900; }
          .badge-neutral { color: #334155 !important; font-weight: 700; }
          .totals-panel {
            border: 1.5px solid #9f1239;
            border-radius: 6px;
            padding: 12px 16px;
            margin-bottom: 14px;
            background: #fff1f2 !important;
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 12px;
            text-align: center;
          }
          .totals-item .lbl {
            font-size: 9.5px;
            font-weight: 700;
            color: #475569;
          }
          .totals-item .val {
            font-size: 13px;
            font-weight: 900;
            margin-top: 3px;
            color: #0f172a;
            font-family: ui-monospace, monospace;
          }
          .totals-item.highlight .val {
            color: #9f1239 !important;
            font-size: 14px;
          }
          .totals-item.highlight.surplus .val { color: #065f46 !important; }
          .closing-text {
            font-size: 10.5px;
            color: #334155;
            margin: 4px 0 18px 0;
            font-weight: 600;
          }
          .signoff-area {
            display: grid;
            grid-template-columns: 1.2fr 1fr;
            gap: 24px;
            align-items: stretch;
            margin-top: 8px;
            padding-top: 14px;
            border-top: 1.5px dashed #64748b;
            page-break-inside: avoid;
            break-inside: avoid;
          }
          .sig-card {
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            text-align: center;
            padding: 8px;
          }
          .sig-role { font-size: 12px; font-weight: 900; color: #0f172a; margin-bottom: 6px; }
          .sig-name { font-size: 11px; font-weight: 700; color: #334155; margin-bottom: 24px; }
          .sig-line {
            border-bottom: 1.5px solid #334155;
            width: 75%;
            margin: 0 auto 5px auto;
          }
          .sig-caption { font-size: 9.5px; color: #64748b; font-weight: 700; }
          .stamp-box {
            border: 2px dashed #475569;
            border-radius: 10px;
            min-height: 110px;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            color: #64748b;
            background: #ffffff;
          }
          .stamp-box strong { font-size: 11.5px; color: #1e293b; margin-bottom: 4px; }
          .stamp-box span { font-size: 9px; color: #64748b; }
          .doc-footer {
            margin-top: 14px;
            padding-top: 8px;
            border-top: 1px solid #cbd5e1;
            display: flex;
            justify-content: space-between;
            font-size: 8.5px;
            color: #64748b;
            font-weight: 600;
          }
        </style>
      </head>
      <body>
        <div class="page-frame">
          <div>
            <div class="letterhead">
              <div>
                <h1 class="brand-name">${escapeHtml(effectiveRestaurant)}</h1>
                <p class="brand-sub">إدارة الحسابات والمراجعة المالية • ${escapeHtml(effectiveBranchLabel)}</p>
                ${crNumber.trim() ? `<p class="brand-sub" style="margin-top:2px;">${escapeHtml(crNumber.trim())}</p>` : ""}
              </div>
              <div class="doc-meta">
                <div><strong>رقم التقرير:</strong> <span class="mono">${escapeHtml(refNumber.trim() || "—")}</span></div>
                <div><strong>تاريخ الإصدار:</strong> <span class="mono">${escapeHtml(reportDate)}</span></div>
                <div><strong>عدد الأيام المشمولة:</strong> ${selectedRows.length} سجل</div>
              </div>
            </div>

            <div class="title-box">
              <h2>${escapeHtml(reportTitle.trim() || "تقرير رسمي تفصيلي بالعجز المالي اليومي")}</h2>
              <div class="period">عن الفترة من ${escapeHtml(summary.minDate)} إلى ${escapeHtml(summary.maxDate)}</div>
            </div>

            <div class="recipient-block">
              <span class="recipient-label">إلى السادة / الجهة المرفوع إليها التقرير:</span>
              ${escapeHtml(effectiveRecipient)}
            </div>

            <p class="intro-text">${escapeHtml(introText.trim())}</p>

            <table>
              <thead>
                <tr>
                  <th style="width:40px;">م</th>
                  <th style="width:110px;">التاريخ</th>
                  <th style="width:100px;">الفرع</th>
                  <th style="width:140px;">مقدار العجز (ريال)</th>
                  <th>ملاحظات</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="3">إجمالي العجز الكلي (${selectedRows.length} يوم)</td>
                  <td class="mono badge-deficit">${formatSar(summary.totalDeficitAbs)} ر</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>

            <div class="totals-panel">
              <div class="totals-item">
                <div class="lbl">عدد أيام العجز المرصودة</div>
                <div class="val">${summary.deficitDaysCount} يوم</div>
              </div>
              <div class="totals-item highlight">
                <div class="lbl">إجمالي العجز الكلي</div>
                <div class="val">${formatSar(summary.totalDeficitAbs)} ريال سعودي</div>
              </div>
            </div>

            <p class="closing-text">
              صدر هذا التقرير بناءً على السجلات المالية المعتمدة، ويقتصر على بيان أيام العجز ومقدار العجز التفصيلي والكلي فقط، وذلك لتقديمه إلى الجهة الموضحة أعلاه لاتخاذ ما يلزم.
            </p>
          </div>

          <div>
            <div class="signoff-area">
              <div class="sig-card">
                <div>
                  <div class="sig-role">${escapeHtml(accountantTitle.trim() || "مسؤول الحسابات")}</div>
                  <div class="sig-name">الاسم: ${escapeHtml(accountantName.trim() || "........................................")}</div>
                </div>
                <div>
                  <div class="sig-line"></div>
                  <div class="sig-caption">التوقيع الرسمي</div>
                </div>
              </div>

              <div class="stamp-box">
                <strong>الختم الرسمي للمطعم</strong>
                <span>${escapeHtml(effectiveRestaurant)}</span>
              </div>
            </div>

            <div class="doc-footer">
              <span>${escapeHtml(effectiveRestaurant)} — مستند مالي رسمي مستقل</span>
              <span>المرجع: ${escapeHtml(refNumber.trim() || "—")} • تاريخ الإصدار: ${escapeHtml(reportDate)}</span>
            </div>
          </div>
        </div>
      </body>
      </html>
    `;

    const oldFrame = document.getElementById("official-deficit-print-frame");
    if (oldFrame) oldFrame.remove();

    const iframe = document.createElement("iframe");
    iframe.id = "official-deficit-print-frame";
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
      onShowToast("❌ تعذر تجهيز ملف PDF الرسمي");
      return;
    }

    frameDoc.open();
    frameDoc.write(docHtml);
    frameDoc.close();

    onShowToast("📄 جاري فتح التقرير الرسمي للحفظ كملف PDF...");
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
    <div className="fixed inset-0 bg-slate-900/65 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden text-right">
        {/* Header */}
        <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FileCheck2 className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-sm font-black">إصدار تقرير العجز الرسمي المستقل (للجهات الرسمية)</h3>
              <p className="text-[10.5px] text-slate-300">
                مستند مستقل باسم المطعم والجهة المستلمة مع جدول العجز التفصيلي والكلي وتوقيع مسؤول الحسابات وخانة الختم الرسمي
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
            title="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {/* Official Details Form */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div className="md:col-span-2 lg:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                اسم الجهة المرفوع لها التقرير *
              </label>
              <input
                type="text"
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="مثال: مكتب المحاسبة القانونية / الإدارة العامة / الجهة القضائية..."
                className="w-full px-3 py-2 text-xs font-bold bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                رقم المرجع
              </label>
              <input
                type="text"
                value={refNumber}
                onChange={(e) => setRefNumber(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono font-bold bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                اسم المطعم
              </label>
              <input
                type="text"
                value={restaurantName}
                onChange={(e) => setRestaurantName(e.target.value)}
                className="w-full px-3 py-2 text-xs font-bold bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                سجل تجاري / رقم ضريبي (اختياري)
              </label>
              <input
                type="text"
                value={crNumber}
                onChange={(e) => setCrNumber(e.target.value)}
                placeholder="مثال: س.ت 1010XXXXXX"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                تاريخ التقرير الرسمي
              </label>
              <input
                type="date"
                value={reportDate}
                onChange={(e) => setReportDate(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                عنوان التقرير
              </label>
              <input
                type="text"
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                className="w-full px-3 py-2 text-xs font-bold bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                اسم مسؤول الحسابات
              </label>
              <input
                type="text"
                value={accountantName}
                onChange={(e) => setAccountantName(e.target.value)}
                placeholder="يُترك فارغاً للكتابة اليدوية عند الرغبة"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                المسمى الوظيفي للموقّع
              </label>
              <input
                type="text"
                value={accountantTitle}
                onChange={(e) => setAccountantTitle(e.target.value)}
                className="w-full px-3 py-2 text-xs font-bold bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="md:col-span-2 lg:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                نص التمهيد الرسمي للخطاب
              </label>
              <textarea
                rows={2}
                value={introText}
                onChange={(e) => setIntroText(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 leading-relaxed"
              />
            </div>
          </div>

          {/* Days Selection */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-black text-slate-900">
                تحديد أيام العجز المدرجة في التقرير الرسمي ({selectedRows.length} من {deficitRows.length} يوم)
              </h4>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={selectAllDeficits}
                  className="px-2.5 py-1 text-[11px] font-bold bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded-md cursor-pointer"
                >
                  تحديد كل أيام العجز ({deficitRows.length})
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="px-2.5 py-1 text-[11px] font-bold bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 rounded-md cursor-pointer"
                >
                  إلغاء التحديد
                </button>
              </div>
            </div>

            {deficitRows.length === 0 ? (
              <div className="p-6 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                لا توجد أيام عجز مسجلة في النطاق المعروض حالياً. تأكد من إدخال حجم السيخ أو اختر مدى زمنياً يحتوي على أيام عجز محفوظة.
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-60 overflow-y-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="sticky top-0 bg-slate-100 z-10">
                    <tr className="font-extrabold text-slate-800">
                      <th className="p-2 border-b border-slate-200 text-center w-10">اختيار</th>
                      <th className="p-2 border-b border-slate-200">التاريخ</th>
                      <th className="p-2 border-b border-slate-200">الفرع</th>
                      <th className="p-2 border-b border-slate-200 text-center">مقدار العجز</th>
                      <th className="p-2 border-b border-slate-200">ملاحظات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {deficitRows.map((r) => {
                      const checked = Boolean(selectedIds[r.id]);
                      return (
                        <tr
                          key={r.id}
                          onClick={() => toggleRow(r.id)}
                          className={`cursor-pointer transition-colors ${
                            checked ? "bg-rose-50/50" : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="p-2 text-center">
                            {checked ? (
                              <CheckSquare className="w-4 h-4 text-slate-900 inline" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-400 inline" />
                            )}
                          </td>
                          <td className="p-2 font-mono font-bold text-slate-900">{r.date}</td>
                          <td className="p-2 font-bold text-slate-700">{r.branch}</td>
                          <td className="p-2 text-center font-mono font-black text-rose-700">
                            {formatSar(Math.abs(r.variance))} ر
                          </td>
                          <td className="p-2 text-slate-500 text-[11px]">{r.notes || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Live Summary Preview */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-center">
              <div className="text-[10.5px] font-bold text-slate-600">عدد أيام العجز المحددة</div>
              <div className="text-lg font-black text-slate-900 font-mono mt-0.5">
                {summary.deficitDaysCount} يوم
              </div>
            </div>
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-center">
              <div className="text-[10.5px] font-bold text-rose-700">إجمالي العجز الكلي للتقرير</div>
              <div className="text-lg font-black text-rose-900 font-mono mt-0.5">
                {formatSar(summary.totalDeficitAbs)} ر
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-slate-50 border-t border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-500">
            التقرير يحتوي تلقائياً على اسم المطعم وتوقيع {accountantTitle || "مسؤول الحسابات"} وخانة الختم الرسمي.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={handleGenerateOfficialPdf}
              disabled={selectedRows.length === 0}
              className="px-4 py-2 text-xs font-black text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            >
              <Printer className="w-4 h-4 text-amber-400" />
              تنزيل التقرير الرسمي (PDF)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
