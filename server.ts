import express from "express";
import compression from "compression";
import path from "path";
import fs from "fs";
import os from "os";
import { Settings, DailyEntry, SharedDiesel, TaxInvoice, UnifiedUser, Purchase, Employee, EmployeeAdvance, EmployeeAttendance, EmployeeDeductionConfig, EmployeeViolation, BakeryEntry, DrinksEntry, TaxCashEntry, InstallmentInvoice, VegGrocRecord, VegGrocItem, SecondAccountantGrocItem, SkewerAuditEntry } from "./src/types";
import { GoogleGenAI, Type, ThinkingLevel } from "@google/genai";
import "dotenv/config";

// Firebase Integration Setup
import { initializeApp } from "firebase/app";
import { 
  getFirestore, doc, getDoc, getDocFromServer, setDoc, getDocs, collection, deleteDoc, initializeFirestore, query, limit
} from "firebase/firestore";

let firebaseConfig: any = null;
const CONFIG_PATH = path.join(process.cwd(), "firebase-applet-config.json");

if (fs.existsSync(CONFIG_PATH)) {
  try {
    firebaseConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
  } catch (err) {
    console.warn("Could not parse firebase-applet-config.json, falling back to defaults.", err);
  }
}

if (!firebaseConfig || !firebaseConfig.projectId) {
  firebaseConfig = {
    projectId: process.env.FIREBASE_PROJECT_ID || process.env.projectId || "rising-haven-0v8b6",
    appId: process.env.FIREBASE_APP_ID || process.env.appId || "1:409272108099:web:275f0ae6fec25ce83fc0f6",
    apiKey: process.env.FIREBASE_API_KEY || process.env.apiKey || "AIzaSyC0C_UO7bcYn-TPkjXQRgk9xlPgAk1GwxE",
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || process.env.authDomain || "rising-haven-0v8b6.firebaseapp.com",
    firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID || process.env.firestoreDatabaseId || "ai-studio-cb271443-c698-46d3-8892-29b8dd346a32",
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || process.env.storageBucket || "rising-haven-0v8b6.firebasestorage.app",
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || process.env.messagingSenderId || "409272108099",
    measurementId: process.env.FIREBASE_MEASUREMENT_ID || process.env.measurementId || ""
  };
}

// Global safety catchers to prevent unhandled errors from crashing the process
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception (prevented server exit):", err);
});

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection (prevented server exit) at:", promise, "reason:", reason);
});

let appFirebase: any;
let db: any;
try {
  appFirebase = initializeApp(firebaseConfig);
  db = initializeFirestore(appFirebase, {
    experimentalForceLongPolling: true,
  }, firebaseConfig.firestoreDatabaseId || "(default)");
} catch (fbErr) {
  console.error("Firebase init error (using fallback):", fbErr);
}

async function testConnection() {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration (the client is offline).");
    }
  }
}


// Initialize Gemini Client Lazily
function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

// Helper to perform Gemini API generation with resilient retries for transient/503/404/quota errors
async function generateContentWithRetry(params: any, maxRetries = 3, delayMs = 500) {
  const aiClient = getAiClient();
  if (!aiClient) {
    throw new Error("لم يتم ضبط متغير البيئة (GEMINI_API_KEY) في خادم الاستضافة (Environment Variables)");
  }
  let attempt = 0;
  // Dynamic fallback models list prioritizing fast, multimodal flash models
  const modelsToTry = [
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-3.6-flash",
    "gemini-3.1-flash-lite"
  ];

  while (attempt <= maxRetries) {
    const currentModel = modelsToTry[attempt % modelsToTry.length];
    try {
      const targetParams = { ...params, model: currentModel };
      
      console.log(`[Gemini API] Requesting ${currentModel} (Attempt ${attempt + 1}/${maxRetries + 1})...`);
      return await aiClient.models.generateContent(targetParams);
    } catch (err: any) {
      const errMsg = err.message || "";
      const isTransient = 
        errMsg.includes("503") || 
        errMsg.includes("404") ||
        errMsg.includes("not available") ||
        errMsg.includes("no longer available") ||
        errMsg.includes("NOT_FOUND") ||
        errMsg.includes("high demand") || 
        errMsg.includes("temporary") || 
        errMsg.includes("UNAVAILABLE") || 
        errMsg.includes("Rate limit") || 
        errMsg.includes("quota") ||
        errMsg.includes("resource exhausted") ||
        errMsg.includes("RESOURCE_EXHAUSTED") ||
        err.status === "UNAVAILABLE" ||
        err.status === "NOT_FOUND" ||
        err.status === 404 ||
        err.status === 429 ||
        err.status === 503;

      if (isTransient && attempt < maxRetries) {
        attempt++;
        const waitTime = attempt === 1 ? 200 : delayMs;
        console.warn(`[Gemini API] Transient/Model error on ${currentModel} (Attempt ${attempt}/${maxRetries}). Retrying with next model in ${waitTime}ms... Error: ${errMsg}`);
        await new Promise((resolve) => setTimeout(resolve, waitTime));
        delayMs *= 1.5;
      } else {
        console.error(`[Gemini API] Error requesting ${currentModel}:`, err);
        throw err;
      }
    }
  }
  throw new Error("فشلت جميع محاولات قراءة الفاتورة عبر الذكاء الاصطناعي");
}

// Initial default settings
const DEFAULT_SETTINGS: Settings = {
  "رسوم_مدى": 0.8,
  "رسوم_فيزا": 1.5,
  "صرف_افتراضي": 350,
  "سقف_بيبسي": 400,
  "سقف_بيبسي_قادسية": 400,
  "سقف_بيبسي_مروج": 400,
  "سقف_بلاستيك": 100,
  "سقف_بلاستيك_قادسية": 100,
  "سقف_بلاستيك_مروج": 100,
  "سقف_صلصات": 150,
  "سقف_صلصات_قادسية": 150,
  "سقف_صلصات_مروج": 150,
  "سقف_ديزل_قادسية": 50,
  "سقف_ديزل_مروج": 30,
  "زيادة_عالي": 25,
  "نسبة_قادسية_ديزل": 70,
  "نسبة_مروج_ديزل": 30,
  "ايام_مقارنة": 7,
  "سقف_نسبة_السلفة_القصوى": 50
};

// Firestore helper functions
function cleanObject(obj: any): any {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) {
    return obj.map(cleanObject);
  }
  if (typeof obj === "object") {
    const cleaned: any = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        cleaned[key] = cleanObject(value);
      }
    }
    return cleaned;
  }
  return obj;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number = 6000, errorMsg: string = "طلب قاعدة البيانات استغرق وقتا طويلا (انتهت المهلة)"): Promise<T> {
  let timeoutId: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error("TIMEOUT"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    if (errMsg === "TIMEOUT") {
      throw new Error("تأخرت قاعدة البيانات في الاستجابة (TIMEOUT). قد يكون السبب تجاوز الحصة المجانية للكتابة (Firestore Quota Exceeded) أو انقطاع في الشبكة.");
    }
    if (errMsg.toLowerCase().includes("quota") || errMsg.toLowerCase().includes("exhausted") || errMsg.toLowerCase().includes("resource-exhausted")) {
      throw new Error("لقد تم تجاوز الحصة اليومية المجانية لقاعدة البيانات (Firestore Quota Exceeded). يرجى الانتظار حتى يتم تصفير العداد اليومي أو ترقية الحساب.");
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function isDeepEqual(obj1: any, obj2: any): boolean {
  if (obj1 === obj2) return true;
  if (obj1 == null || obj2 == null) return false;
  if (typeof obj1 !== typeof obj2) return false;
  
  if (typeof obj1 === "object") {
    if (Array.isArray(obj1)) {
      if (!Array.isArray(obj2) || obj1.length !== obj2.length) return false;
      for (let i = 0; i < obj1.length; i++) {
        if (!isDeepEqual(obj1[i], obj2[i])) return false;
      }
      return true;
    } else {
      const keys1 = Object.keys(obj1);
      const keys2 = Object.keys(obj2);
      if (keys1.length !== keys2.length) return false;
      for (const key of keys1) {
        if (!keys2.includes(key)) return false;
        if (!isDeepEqual(obj1[key], obj2[key])) return false;
      }
      return true;
    }
  }
  return obj1 === obj2;
}

const DATA_BACKUP_DIR = path.join(process.cwd(), "data");
if (!fs.existsSync(DATA_BACKUP_DIR)) {
  try {
    fs.mkdirSync(DATA_BACKUP_DIR, { recursive: true });
  } catch {}
}

function readBackupJson<T>(filename: string, fallback: T): T {
  try {
    const filePath = path.join(DATA_BACKUP_DIR, filename);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf-8");
      return JSON.parse(raw) as T;
    }
  } catch (e) {
    console.warn(`[Local Cache] Failed reading ${filename}:`, e);
  }
  return fallback;
}

function writeBackupJson(filename: string, data: any): void {
  try {
    const filePath = path.join(DATA_BACKUP_DIR, filename);
    fs.writeFileSync(filePath, JSON.stringify(data), "utf-8");
  } catch (e) {
    console.warn(`[Local Cache] Failed writing ${filename}:`, e);
  }
}

function hasBackupJson(filename: string): boolean {
  try {
    const filePath = path.join(DATA_BACKUP_DIR, filename);
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

// Global flag to track if Firestore free daily read quota has been exceeded
let isFirestoreReadQuotaExceeded = false;
let firestoreQuotaExceededAt = 0;
const FIRESTORE_QUOTA_COOLDOWN_MS = 5 * 60 * 1000;

function isQuotaBlocked(): boolean {
  if (!isFirestoreReadQuotaExceeded) return false;
  if (Date.now() - firestoreQuotaExceededAt >= FIRESTORE_QUOTA_COOLDOWN_MS) {
    isFirestoreReadQuotaExceeded = false;
    firestoreQuotaExceededAt = 0;
    return false;
  }
  return true;
}

function checkFirestoreError(err: any): void {
  const msg = String(err?.message || err || "");
  if (msg.includes("Quota limit exceeded") || msg.includes("Quota exceeded") || msg.includes("Free daily read units")) {
    isFirestoreReadQuotaExceeded = true;
    firestoreQuotaExceededAt = Date.now();
  }
}

// In-memory caches to prevent redundant reads and writes (saving >99% of Firestore reads/writes)
let cachedSettings: Settings | null = null;

async function getSettings(): Promise<Settings> {
  if (cachedSettings) {
    return { ...cachedSettings };
  }
  if (hasBackupJson("settings_backup.json")) {
    const localSettings = readBackupJson<Settings | null>("settings_backup.json", null);
    if (localSettings) {
      cachedSettings = {
        ...DEFAULT_SETTINGS,
        ...localSettings,
        "سقف_بيبسي_قادسية": localSettings.سقف_بيبسي_قادسية ?? localSettings.سقف_بيبسي ?? DEFAULT_SETTINGS.سقف_بيبسي_قادسية,
        "سقف_بيبسي_مروج": localSettings.سقف_بيبسي_مروج ?? localSettings.سقف_بيبسي ?? DEFAULT_SETTINGS.سقف_بيبسي_مروج,
        "سقف_بلاستيك_قادسية": localSettings.سقف_بلاستيك_قادسية ?? localSettings.سقف_بلاستيك ?? DEFAULT_SETTINGS.سقف_بلاستيك_قادسية,
        "سقف_بلاستيك_مروج": localSettings.سقف_بلاستيك_مروج ?? localSettings.سقف_بلاستيك ?? DEFAULT_SETTINGS.سقف_بلاستيك_مروج,
        "سقف_صلصات_قادسية": localSettings.سقف_صلصات_قادسية ?? localSettings.سقف_صلصات ?? DEFAULT_SETTINGS.سقف_صلصات_قادسية,
        "سقف_صلصات_مروج": localSettings.سقف_صلصات_مروج ?? localSettings.سقف_صلصات ?? DEFAULT_SETTINGS.سقف_صلصات_مروج,
      };
      setTimeout(() => { reconcileAllEmployeeDataAndSettings().catch(() => {}); }, 10);
      return { ...cachedSettings };
    }
  }

  if (isFirestoreReadQuotaExceeded) {
    cachedSettings = { ...DEFAULT_SETTINGS };
    writeBackupJson("settings_backup.json", cachedSettings);
    return { ...cachedSettings };
  }

  try {
    const snap = await getDoc(doc(db, "settings", "app_settings"));
    if (snap.exists()) {
      const data = snap.data() as Settings;
      cachedSettings = {
        ...DEFAULT_SETTINGS,
        ...data,
        "سقف_بيبسي_قادسية": data.سقف_بيبسي_قادسية ?? data.سقف_بيبسي ?? DEFAULT_SETTINGS.سقف_بيبسي_قادسية,
        "سقف_بيبسي_مروج": data.سقف_بيبسي_مروج ?? data.سقف_بيبسي ?? DEFAULT_SETTINGS.سقف_بيبسي_مروج,
        "سقف_بلاستيك_قادسية": data.سقف_بلاستيك_قادسية ?? data.سقف_بلاستيك ?? DEFAULT_SETTINGS.سقف_بلاستيك_قادسية,
        "سقف_بلاستيك_مروج": data.سقف_بلاستيك_مروج ?? data.سقف_بلاستيك ?? DEFAULT_SETTINGS.سقف_بلاستيك_مروج,
        "سقف_صلصات_قادسية": data.سقف_صلصات_قادسية ?? data.سقف_صلصات ?? DEFAULT_SETTINGS.سقف_صلصات_قادسية,
        "سقف_صلصات_مروج": data.سقف_صلصات_مروج ?? data.سقف_صلصات ?? DEFAULT_SETTINGS.سقف_صلصات_مروج,
      } as Settings;
      writeBackupJson("settings_backup.json", cachedSettings);
      return { ...cachedSettings };
    } else {
      await setDoc(doc(db, "settings", "app_settings"), cleanObject(DEFAULT_SETTINGS)).catch(() => {});
      cachedSettings = { ...DEFAULT_SETTINGS };
      writeBackupJson("settings_backup.json", cachedSettings);
      return { ...cachedSettings };
    }
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not read settings from Firestore, using local defaults:", err);
    cachedSettings = { ...DEFAULT_SETTINGS };
    writeBackupJson("settings_backup.json", cachedSettings);
    return DEFAULT_SETTINGS;
  }
}

async function saveSettings(settings: Settings): Promise<void> {
  cachedSettings = { ...settings };
  writeBackupJson("settings_backup.json", cachedSettings);
  try {
    await setDoc(doc(db, "settings", "app_settings"), cleanObject(settings));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving settings to Firestore (preserved locally):", err);
  }
}

const DEFAULT_DEDUCTION_CONFIG: EmployeeDeductionConfig = {
  id: "global-rules",
  simpleThresholdMinutes: 15,
  mediumThresholdMinutes: 30,
  largeThresholdMinutes: 60,
  simpleMaxWarnings: 3,
  simpleDeductionHours: 1,
  mediumDeductionHours: 3,
  largeDeductionDayFraction: 0.5,
  severeDeductionDayFraction: 1.0
};

let cachedDeductionConfig: EmployeeDeductionConfig | null = null;

async function getEmployeeDeductionConfig(): Promise<EmployeeDeductionConfig> {
  if (cachedDeductionConfig) return { ...cachedDeductionConfig };
  if (hasBackupJson("employee_deduction_rules_backup.json")) {
    const local = readBackupJson<EmployeeDeductionConfig | null>("employee_deduction_rules_backup.json", null);
    if (local) {
      cachedDeductionConfig = { ...local };
      setTimeout(() => { reconcileAllEmployeeDataAndSettings().catch(() => {}); }, 10);
      return { ...cachedDeductionConfig };
    }
  }

  if (isFirestoreReadQuotaExceeded) {
    cachedDeductionConfig = { ...DEFAULT_DEDUCTION_CONFIG };
    writeBackupJson("employee_deduction_rules_backup.json", cachedDeductionConfig);
    return { ...cachedDeductionConfig };
  }

  try {
    const snap = await getDoc(doc(db, "settings", "employee_deduction_rules"));
    if (snap.exists()) {
      cachedDeductionConfig = snap.data() as EmployeeDeductionConfig;
      writeBackupJson("employee_deduction_rules_backup.json", cachedDeductionConfig);
      return { ...cachedDeductionConfig };
    } else {
      await setDoc(doc(db, "settings", "employee_deduction_rules"), cleanObject(DEFAULT_DEDUCTION_CONFIG)).catch(() => {});
      cachedDeductionConfig = { ...DEFAULT_DEDUCTION_CONFIG };
      writeBackupJson("employee_deduction_rules_backup.json", cachedDeductionConfig);
      return { ...cachedDeductionConfig };
    }
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Error reading employee deduction rules from Firestore, using defaults:", err);
    cachedDeductionConfig = { ...DEFAULT_DEDUCTION_CONFIG };
    writeBackupJson("employee_deduction_rules_backup.json", cachedDeductionConfig);
    return DEFAULT_DEDUCTION_CONFIG;
  }
}

async function saveEmployeeDeductionConfig(config: EmployeeDeductionConfig): Promise<void> {
  cachedDeductionConfig = { ...config };
  writeBackupJson("employee_deduction_rules_backup.json", cachedDeductionConfig);
  try {
    await setDoc(doc(db, "settings", "employee_deduction_rules"), cleanObject(config));
  } catch (err) {
    console.error("Error saving employee deduction rules to Firestore:", err);
  }
}

let usersCache = new Map<string, UnifiedUser>();
let usersLoaded = false;

async function getUsers(): Promise<UnifiedUser[]> {
  if (usersLoaded) {
    return Array.from(usersCache.values()).map(u => ({ ...u }));
  }
  // Try fetching fresh users from Firestore first so accounts and passwords are always synced
  if (!isFirestoreReadQuotaExceeded) {
    try {
      const snap = await withTimeout(getDocs(collection(db, "users")), 5000);
      const list: UnifiedUser[] = [];
      usersCache.clear();
      snap.forEach((d) => {
        const data = d.data() as UnifiedUser;
        if (data) {
          if (!data.id) data.id = d.id;
          list.push(data);
          usersCache.set(data.id, data);
        }
      });
      if (list.length > 0) {
        writeBackupJson("users_backup.json", list);
        usersLoaded = true;
        return list;
      }
    } catch (e) {
      console.warn("Could not fetch users directly from Firestore, checking backup:", e);
    }
  }
  if (hasBackupJson("users_backup.json")) {
    const localUsers = readBackupJson<UnifiedUser[]>("users_backup.json", []);
    if (localUsers.length > 0) {
      usersCache.clear();
      localUsers.forEach(u => { if (u && u.id) usersCache.set(u.id, u); });
      usersLoaded = true;
      return Array.from(usersCache.values()).map(u => ({ ...u }));
    }
  }
  if (isFirestoreReadQuotaExceeded) {
    const defaultList: UnifiedUser[] = [{
      id: "admin",
      username: "admin",
      displayName: "المدير العام",
      password: "123",
      role: "مدير",
      status: "نشط",
      branch: "الكل",
      createdAt: new Date().toISOString()
    }];
    defaultList.forEach(u => usersCache.set(u.id, u));
    writeBackupJson("users_backup.json", defaultList);
    usersLoaded = true;
    return defaultList;
  }
  try {
    const snap = await getDocs(collection(db, "users"));
    const list: UnifiedUser[] = [];
    usersCache.clear();
    snap.forEach((d) => {
      const data = d.data() as UnifiedUser;
      if (data) {
        if (!data.id) data.id = d.id;
        list.push(data);
        usersCache.set(data.id, data);
      }
    });

    if (list.length === 0) {
      const defaultAdmin: UnifiedUser = {
        id: "admin",
        username: "admin",
        displayName: "المدير العام",
        password: "123",
        role: "مدير",
        status: "نشط",
        branch: "الكل",
        createdAt: new Date().toISOString()
      };
      await setDoc(doc(db, "users", "admin"), cleanObject(defaultAdmin)).catch(() => {});
      list.push(defaultAdmin);
      usersCache.set(defaultAdmin.id, defaultAdmin);
    }

    writeBackupJson("users_backup.json", list);
    usersLoaded = true;
    return list;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not load users from Firestore, using default admin:", err);
    const defaultList: UnifiedUser[] = [{
      id: "admin",
      username: "admin",
      displayName: "المدير العام",
      password: "123",
      role: "مدير",
      status: "نشط",
      branch: "الكل",
      createdAt: new Date().toISOString()
    }];
    defaultList.forEach(u => usersCache.set(u.id, u));
    writeBackupJson("users_backup.json", defaultList);
    usersLoaded = true;
    return defaultList;
  }
}

async function saveUser(user: UnifiedUser): Promise<void> {
  usersCache.set(user.id, user);
  usersLoaded = true;
  writeBackupJson("users_backup.json", Array.from(usersCache.values()));
  try {
    await setDoc(doc(db, "users", user.id), cleanObject(user));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving user to Firestore:", err);
  }
}

async function deleteUser(userId: string): Promise<void> {
  usersCache.delete(userId);
  writeBackupJson("users_backup.json", Array.from(usersCache.values()));
  try {
    await deleteDoc(doc(db, "users", userId));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error deleting user from Firestore:", err);
  }
}

// --- EMPLOYEE HELPERS (Local-first with resilient Firestore recovery) ---
const employeesCache = new Map<string, Employee>();
let employeesLoaded = false;
const pendingEmployeeSync = new Set<string>();
const pendingEmployeeDelete = new Set<string>();

async function getEmployees(): Promise<Employee[]> {
  if (employeesLoaded && employeesCache.size > 0) {
    triggerEmployeeReconcileIfStale();
    return Array.from(employeesCache.values()).map(e => ({ ...e }));
  }
  if (!employeesLoaded && hasBackupJson("employees_backup.json")) {
    const local = readBackupJson<Employee[]>("employees_backup.json", []);
    if (Array.isArray(local) && local.length > 0) {
      employeesCache.clear();
      local.forEach(e => { if (e && e.id) employeesCache.set(e.id, e); });
      employeesLoaded = true;
      triggerEmployeeReconcileIfStale();
      return Array.from(employeesCache.values()).map(e => ({ ...e }));
    }
  }
  if (employeesLoaded && employeesCache.size === 0 && isQuotaBlocked()) {
    return [];
  }
  if (isQuotaBlocked()) {
    // Do NOT lock employeesLoaded = true or overwrite backup with []
    return Array.from(employeesCache.values()).map(e => ({ ...e }));
  }
  try {
    const snap = await getDocs(collection(db, "employees"));
    const list: Employee[] = [];
    const nextMap = new Map<string, Employee>();
    snap.forEach((d) => {
      if (d.id.startsWith("test_perm")) {
        deleteDoc(doc(db, "employees", d.id)).catch(() => {});
        return;
      }
      const data = d.data() as any;
      if (data && !data.test && (data.name || data.salary !== undefined)) {
        if (!data.id) data.id = d.id;
        if (!pendingEmployeeDelete.has(data.id)) {
          nextMap.set(data.id, data as Employee);
        }
      }
    });
    // Preserve any local records awaiting cloud retry
    pendingEmployeeSync.forEach((id) => {
      const localItem = employeesCache.get(id);
      if (localItem) nextMap.set(id, localItem);
    });
    employeesCache.clear();
    nextMap.forEach((val, key) => {
      employeesCache.set(key, val);
      list.push(val);
    });
    writeBackupJson("employees_backup.json", list);
    employeesLoaded = true;
    return list.map(e => ({ ...e }));
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not load employees from Firestore, preserving cached state (will retry later):", err);
    // Do NOT lock employeesLoaded = true or overwrite backup with []
    return Array.from(employeesCache.values()).map(e => ({ ...e }));
  }
}

async function saveEmployee(emp: Employee): Promise<void> {
  employeesCache.set(emp.id, emp);
  employeesLoaded = true;
  pendingEmployeeDelete.delete(emp.id);
  writeBackupJson("employees_backup.json", Array.from(employeesCache.values()));
  try {
    await setDoc(doc(db, "employees", emp.id), cleanObject(emp));
    pendingEmployeeSync.delete(emp.id);
  } catch (err) {
    pendingEmployeeSync.add(emp.id);
    checkFirestoreError(err);
    console.warn("Could not persist employee to Firestore (queued for retry & preserved in local cache):", err);
  }
}

async function deleteEmployee(id: string): Promise<void> {
  employeesCache.delete(id);
  pendingEmployeeSync.delete(id);
  writeBackupJson("employees_backup.json", Array.from(employeesCache.values()));
  try {
    await deleteDoc(doc(db, "employees", id));
    pendingEmployeeDelete.delete(id);
  } catch (err) {
    pendingEmployeeDelete.add(id);
    checkFirestoreError(err);
    console.warn("Could not delete employee from Firestore (queued for retry & removed in local cache):", err);
  }
}

const employeeAdvancesCache = new Map<string, EmployeeAdvance>();
let employeeAdvancesLoaded = false;
const pendingAdvanceSync = new Set<string>();
const pendingAdvanceDelete = new Set<string>();

async function getEmployeeAdvances(): Promise<EmployeeAdvance[]> {
  if (employeeAdvancesLoaded && employeeAdvancesCache.size > 0) {
    triggerEmployeeReconcileIfStale();
    return Array.from(employeeAdvancesCache.values()).map(a => ({ ...a }));
  }
  if (!employeeAdvancesLoaded && hasBackupJson("employee_advances_backup.json")) {
    const local = readBackupJson<EmployeeAdvance[]>("employee_advances_backup.json", []);
    if (Array.isArray(local) && local.length > 0) {
      employeeAdvancesCache.clear();
      local.forEach(a => { if (a && a.id) employeeAdvancesCache.set(a.id, a); });
      employeeAdvancesLoaded = true;
      triggerEmployeeReconcileIfStale();
      return Array.from(employeeAdvancesCache.values()).map(a => ({ ...a }));
    }
  }
  if (isQuotaBlocked()) {
    return Array.from(employeeAdvancesCache.values()).map(a => ({ ...a }));
  }
  try {
    const snap = await getDocs(collection(db, "employee_advances"));
    const list: EmployeeAdvance[] = [];
    const nextMap = new Map<string, EmployeeAdvance>();
    snap.forEach((d) => {
      if (d.id.startsWith("test_perm")) {
        deleteDoc(doc(db, "employee_advances", d.id)).catch(() => {});
        return;
      }
      const data = d.data() as any;
      if (data && !data.test && (data.employeeId || data.amount !== undefined)) {
        if (!data.id) data.id = d.id;
        if (!pendingAdvanceDelete.has(data.id)) {
          nextMap.set(data.id, data as EmployeeAdvance);
        }
      }
    });
    pendingAdvanceSync.forEach((id) => {
      const localItem = employeeAdvancesCache.get(id);
      if (localItem) nextMap.set(id, localItem);
    });
    employeeAdvancesCache.clear();
    nextMap.forEach((val, key) => {
      employeeAdvancesCache.set(key, val);
      list.push(val);
    });
    writeBackupJson("employee_advances_backup.json", list);
    employeeAdvancesLoaded = true;
    return list.map(a => ({ ...a }));
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not load advances from Firestore, preserving cached state (will retry later):", err);
    return Array.from(employeeAdvancesCache.values()).map(a => ({ ...a }));
  }
}

async function saveEmployeeAdvance(adv: EmployeeAdvance): Promise<void> {
  employeeAdvancesCache.set(adv.id, adv);
  employeeAdvancesLoaded = true;
  pendingAdvanceDelete.delete(adv.id);
  writeBackupJson("employee_advances_backup.json", Array.from(employeeAdvancesCache.values()));
  try {
    await setDoc(doc(db, "employee_advances", adv.id), cleanObject(adv));
    pendingAdvanceSync.delete(adv.id);
  } catch (err) {
    pendingAdvanceSync.add(adv.id);
    checkFirestoreError(err);
    console.warn("Could not persist advance to Firestore (queued for retry & preserved in local cache):", err);
  }
}

async function deleteEmployeeAdvance(id: string): Promise<void> {
  employeeAdvancesCache.delete(id);
  pendingAdvanceSync.delete(id);
  writeBackupJson("employee_advances_backup.json", Array.from(employeeAdvancesCache.values()));
  try {
    await deleteDoc(doc(db, "employee_advances", id));
    pendingAdvanceDelete.delete(id);
  } catch (err) {
    pendingAdvanceDelete.add(id);
    checkFirestoreError(err);
    console.warn("Could not delete advance from Firestore (queued for retry & removed in local cache):", err);
  }
}

const employeeViolationsCache = new Map<string, EmployeeViolation>();
let employeeViolationsLoaded = false;
const pendingViolationSync = new Set<string>();
const pendingViolationDelete = new Set<string>();

async function getEmployeeViolations(): Promise<EmployeeViolation[]> {
  if (employeeViolationsLoaded && employeeViolationsCache.size > 0) {
    triggerEmployeeReconcileIfStale();
    return Array.from(employeeViolationsCache.values()).map(v => ({ ...v }));
  }
  if (!employeeViolationsLoaded && hasBackupJson("employee_violations_backup.json")) {
    const local = readBackupJson<EmployeeViolation[]>("employee_violations_backup.json", []);
    if (Array.isArray(local) && local.length > 0) {
      employeeViolationsCache.clear();
      local.forEach(v => { if (v && v.id) employeeViolationsCache.set(v.id, v); });
      employeeViolationsLoaded = true;
      triggerEmployeeReconcileIfStale();
      return Array.from(employeeViolationsCache.values()).map(v => ({ ...v }));
    }
  }
  if (isQuotaBlocked()) {
    return Array.from(employeeViolationsCache.values()).map(v => ({ ...v }));
  }
  try {
    const snap = await getDocs(collection(db, "employee_violations"));
    const list: EmployeeViolation[] = [];
    const nextMap = new Map<string, EmployeeViolation>();
    snap.forEach((d) => {
      if (d.id.startsWith("test_perm")) {
        deleteDoc(doc(db, "employee_violations", d.id)).catch(() => {});
        return;
      }
      const data = d.data() as any;
      if (data && !data.test && (data.employeeId || data.employeeName || data.description)) {
        if (!data.id) data.id = d.id;
        if (!pendingViolationDelete.has(data.id)) {
          nextMap.set(data.id, data as EmployeeViolation);
        }
      }
    });
    pendingViolationSync.forEach((id) => {
      const localItem = employeeViolationsCache.get(id);
      if (localItem) nextMap.set(id, localItem);
    });
    employeeViolationsCache.clear();
    nextMap.forEach((val, key) => {
      employeeViolationsCache.set(key, val);
      list.push(val);
    });
    writeBackupJson("employee_violations_backup.json", list);
    employeeViolationsLoaded = true;
    return list.map(v => ({ ...v }));
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not load violations from Firestore, preserving cached state (will retry later):", err);
    return Array.from(employeeViolationsCache.values()).map(v => ({ ...v }));
  }
}

async function saveEmployeeViolation(v: EmployeeViolation): Promise<void> {
  employeeViolationsCache.set(v.id, v);
  employeeViolationsLoaded = true;
  pendingViolationDelete.delete(v.id);
  writeBackupJson("employee_violations_backup.json", Array.from(employeeViolationsCache.values()));
  try {
    await setDoc(doc(db, "employee_violations", v.id), cleanObject(v));
    pendingViolationSync.delete(v.id);
  } catch (err) {
    pendingViolationSync.add(v.id);
    checkFirestoreError(err);
    console.warn("Could not persist violation to Firestore (queued for retry & preserved in local cache):", err);
  }
}

async function deleteEmployeeViolation(id: string): Promise<void> {
  employeeViolationsCache.delete(id);
  pendingViolationSync.delete(id);
  writeBackupJson("employee_violations_backup.json", Array.from(employeeViolationsCache.values()));
  try {
    await deleteDoc(doc(db, "employee_violations", id));
    pendingViolationDelete.delete(id);
  } catch (err) {
    pendingViolationDelete.add(id);
    checkFirestoreError(err);
    console.warn("Could not delete violation from Firestore (queued for retry & removed in local cache):", err);
  }
}

const employeeAttendanceCache = new Map<string, EmployeeAttendance>();
let employeeAttendanceLoaded = false;
const pendingAttendanceSync = new Set<string>();
const pendingAttendanceDelete = new Set<string>();

async function getEmployeeAttendance(): Promise<EmployeeAttendance[]> {
  if (employeeAttendanceLoaded && employeeAttendanceCache.size > 0) {
    triggerEmployeeReconcileIfStale();
    return Array.from(employeeAttendanceCache.values()).map(a => ({ ...a }));
  }
  if (!employeeAttendanceLoaded && hasBackupJson("employee_attendance_backup.json")) {
    const local = readBackupJson<EmployeeAttendance[]>("employee_attendance_backup.json", []);
    if (Array.isArray(local) && local.length > 0) {
      employeeAttendanceCache.clear();
      local.forEach(a => { if (a && a.id) employeeAttendanceCache.set(a.id, a); });
      employeeAttendanceLoaded = true;
      triggerEmployeeReconcileIfStale();
      return Array.from(employeeAttendanceCache.values()).map(a => ({ ...a }));
    }
  }
  if (isQuotaBlocked()) {
    return Array.from(employeeAttendanceCache.values()).map(a => ({ ...a }));
  }
  try {
    const snap = await getDocs(collection(db, "employee_attendance"));
    const list: EmployeeAttendance[] = [];
    const nextMap = new Map<string, EmployeeAttendance>();
    snap.forEach((d) => {
      if (d.id.startsWith("test_perm")) {
        deleteDoc(doc(db, "employee_attendance", d.id)).catch(() => {});
        return;
      }
      const data = d.data() as any;
      if (data && !data.test && (data.employeeId || data.date || data.arrivalTime)) {
        if (!data.id) data.id = d.id;
        if (!pendingAttendanceDelete.has(data.id)) {
          nextMap.set(data.id, data as EmployeeAttendance);
        }
      }
    });
    pendingAttendanceSync.forEach((id) => {
      const localItem = employeeAttendanceCache.get(id);
      if (localItem) nextMap.set(id, localItem);
    });
    employeeAttendanceCache.clear();
    nextMap.forEach((val, key) => {
      employeeAttendanceCache.set(key, val);
      list.push(val);
    });
    writeBackupJson("employee_attendance_backup.json", list);
    employeeAttendanceLoaded = true;
    return list.map(a => ({ ...a }));
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not load attendance from Firestore, preserving cached state (will retry later):", err);
    return Array.from(employeeAttendanceCache.values()).map(a => ({ ...a }));
  }
}

async function saveEmployeeAttendance(att: EmployeeAttendance): Promise<void> {
  employeeAttendanceCache.set(att.id, att);
  employeeAttendanceLoaded = true;
  pendingAttendanceDelete.delete(att.id);
  writeBackupJson("employee_attendance_backup.json", Array.from(employeeAttendanceCache.values()));
  try {
    await setDoc(doc(db, "employee_attendance", att.id), cleanObject(att));
    pendingAttendanceSync.delete(att.id);
  } catch (err) {
    pendingAttendanceSync.add(att.id);
    checkFirestoreError(err);
    console.warn("Could not persist attendance to Firestore (queued for retry & preserved in local cache):", err);
  }
}

async function deleteEmployeeAttendance(id: string): Promise<void> {
  employeeAttendanceCache.delete(id);
  pendingAttendanceSync.delete(id);
  writeBackupJson("employee_attendance_backup.json", Array.from(employeeAttendanceCache.values()));
  try {
    await deleteDoc(doc(db, "employee_attendance", id));
    pendingAttendanceDelete.delete(id);
  } catch (err) {
    pendingAttendanceDelete.add(id);
    checkFirestoreError(err);
    console.warn("Could not delete attendance from Firestore (queued for retry & removed in local cache):", err);
  }
}

// Background bidirectional reconciler with automatic retry after failures/cooldown
let isReconciling = false;
let lastReconcileAttemptAt = 0;
let lastReconcileSucceeded = false;
let settingsInitialReconciled = false;
const RECONCILE_SUCCESS_COOLDOWN_MS = 5 * 60 * 1000;
const RECONCILE_RETRY_COOLDOWN_MS = 30 * 1000;

function hasPendingEmployeeWrites(): boolean {
  return (
    pendingEmployeeSync.size > 0 ||
    pendingEmployeeDelete.size > 0 ||
    pendingAdvanceSync.size > 0 ||
    pendingAdvanceDelete.size > 0 ||
    pendingViolationSync.size > 0 ||
    pendingViolationDelete.size > 0 ||
    pendingAttendanceSync.size > 0 ||
    pendingAttendanceDelete.size > 0
  );
}

function triggerEmployeeReconcileIfStale(): void {
  if (isReconciling || isQuotaBlocked() || !db) return;
  const elapsed = Date.now() - lastReconcileAttemptAt;
  const cooldown = hasPendingEmployeeWrites() || !lastReconcileSucceeded
    ? RECONCILE_RETRY_COOLDOWN_MS
    : RECONCILE_SUCCESS_COOLDOWN_MS;
  if (elapsed >= cooldown) {
    setTimeout(() => { reconcileAllEmployeeDataAndSettings().catch(() => {}); }, 10);
  }
}

async function reconcileCollectionBidirectional<T extends { id: string }>(
  collectionName: string,
  backupFilename: string,
  cache: Map<string, T>,
  pendingSync: Set<string>,
  pendingDelete: Set<string>,
  isValidDoc: (data: any) => boolean,
  markLoaded: () => void
): Promise<boolean> {
  // 1. Flush pending deletes first
  for (const id of Array.from(pendingDelete)) {
    try {
      await deleteDoc(doc(db, collectionName, id));
      pendingDelete.delete(id);
    } catch (e) {
      checkFirestoreError(e);
      if (isQuotaBlocked()) return false;
    }
  }
  // 2. Flush pending writes (items that failed to save earlier)
  for (const id of Array.from(pendingSync)) {
    const item = cache.get(id);
    if (!item) {
      pendingSync.delete(id);
      continue;
    }
    try {
      await setDoc(doc(db, collectionName, id), cleanObject(item));
      pendingSync.delete(id);
    } catch (e) {
      checkFirestoreError(e);
      if (isQuotaBlocked()) return false;
    }
  }
  // 3. Pull authoritative state from Firestore and merge safely
  const keysBeforePull = new Set(cache.keys());
  try {
    const snap = await getDocs(collection(db, collectionName));
    let changed = false;
    const cloudIds = new Set<string>();
    snap.forEach((d) => {
      if (d.id.startsWith("test_perm")) return;
      const data = d.data() as any;
      if (data && !data.test && isValidDoc(data)) {
        const id = data.id || d.id;
        data.id = id;
        cloudIds.add(id);
        if (pendingDelete.has(id) || pendingSync.has(id)) return;
        const existing = cache.get(id);
        if (!existing || !isDeepEqual(existing, data)) {
          cache.set(id, data as T);
          changed = true;
        }
      }
    });
    // Remove records that existed before the pull and are no longer in Firestore (unless queued locally)
    keysBeforePull.forEach((id) => {
      if (!cloudIds.has(id) && !pendingSync.has(id)) {
        cache.delete(id);
        changed = true;
      }
    });
    if (changed || !hasBackupJson(backupFilename)) {
      writeBackupJson(backupFilename, Array.from(cache.values()));
    }
    markLoaded();
    return true;
  } catch (e) {
    checkFirestoreError(e);
    return false;
  }
}

async function reconcileAllEmployeeDataAndSettings(): Promise<void> {
  if (isReconciling || isQuotaBlocked() || !db) return;
  isReconciling = true;
  lastReconcileAttemptAt = Date.now();
  let allSucceeded = true;
  try {
    // 1. Reconcile Settings (once, preserving original behavior)
    if (!settingsInitialReconciled) {
      let settingsOk = true;
      try {
        const snap = await getDoc(doc(db, "settings", "app_settings"));
        if (snap.exists()) {
          const cloudData = snap.data() as Settings;
          cachedSettings = {
            ...DEFAULT_SETTINGS,
            ...cloudData,
            ...(cachedSettings || {}),
          };
          writeBackupJson("settings_backup.json", cachedSettings);
        } else if (cachedSettings) {
          await setDoc(doc(db, "settings", "app_settings"), cleanObject(cachedSettings)).catch(() => {});
        }
      } catch (e) {
        checkFirestoreError(e);
        settingsOk = false;
      }

      // 2. Reconcile Employee Deduction Rules (once, preserving original behavior)
      try {
        const snap = await getDoc(doc(db, "settings", "employee_deduction_rules"));
        if (snap.exists()) {
          const cloudData = snap.data() as EmployeeDeductionConfig;
          cachedDeductionConfig = {
            ...DEFAULT_DEDUCTION_CONFIG,
            ...cloudData,
            ...(cachedDeductionConfig || {}),
          };
          writeBackupJson("employee_deduction_rules_backup.json", cachedDeductionConfig);
        } else if (cachedDeductionConfig) {
          await setDoc(doc(db, "settings", "employee_deduction_rules"), cleanObject(cachedDeductionConfig)).catch(() => {});
        }
      } catch (e) {
        checkFirestoreError(e);
        settingsOk = false;
      }
      if (settingsOk) settingsInitialReconciled = true;
      else allSucceeded = false;
    }

    // 3. Reconcile Employees
    const empOk = await reconcileCollectionBidirectional<Employee>(
      "employees",
      "employees_backup.json",
      employeesCache,
      pendingEmployeeSync,
      pendingEmployeeDelete,
      (data) => Boolean(data.name || data.salary !== undefined || data.id),
      () => { employeesLoaded = true; }
    );
    if (!empOk) allSucceeded = false;

    // 4. Reconcile Advances
    const advOk = await reconcileCollectionBidirectional<EmployeeAdvance>(
      "employee_advances",
      "employee_advances_backup.json",
      employeeAdvancesCache,
      pendingAdvanceSync,
      pendingAdvanceDelete,
      (data) => Boolean(data.employeeId || data.amount !== undefined),
      () => { employeeAdvancesLoaded = true; }
    );
    if (!advOk) allSucceeded = false;

    // 5. Reconcile Violations
    const violOk = await reconcileCollectionBidirectional<EmployeeViolation>(
      "employee_violations",
      "employee_violations_backup.json",
      employeeViolationsCache,
      pendingViolationSync,
      pendingViolationDelete,
      (data) => Boolean(data.employeeId || data.employeeName || data.description),
      () => { employeeViolationsLoaded = true; }
    );
    if (!violOk) allSucceeded = false;

    // 6. Reconcile Attendance
    const attOk = await reconcileCollectionBidirectional<EmployeeAttendance>(
      "employee_attendance",
      "employee_attendance_backup.json",
      employeeAttendanceCache,
      pendingAttendanceSync,
      pendingAttendanceDelete,
      (data) => Boolean(data.employeeId || data.date || data.arrivalTime),
      () => { employeeAttendanceLoaded = true; }
    );
    if (!attOk) allSucceeded = false;

    lastReconcileSucceeded = allSucceeded;
  } catch (err) {
    lastReconcileSucceeded = false;
    console.warn("Background reconciliation error:", err);
  } finally {
    isReconciling = false;
  }
}

// In-memory cache to prevent redundant writes (saving over 99% of Firestore writes)
const daysCache = new Map<string, any>();
let daysLoaded = false;

const taxInvoicesCache = new Map<string, any>();
let taxInvoicesLoaded = false;
let inFlightTaxInvoicesPromise: Promise<TaxInvoice[]> | null = null;
let lastTaxInvoicesSyncAt = 0;

const dieselsCache = new Map<string, any>();
let dieselsLoaded = false;

const purchasesCache = new Map<string, any>();
let purchasesLoaded = false;

const DAYS_BACKUP_FILE = path.join(DATA_BACKUP_DIR, "days_backup.json");
function loadDaysFromFile(): DailyEntry[] {
  try {
    if (fs.existsSync(DAYS_BACKUP_FILE)) {
      const content = fs.readFileSync(DAYS_BACKUP_FILE, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn("Could not read local days backup file:", err);
  }
  return [];
}

function saveDaysToFile(days: DailyEntry[]): void {
  try {
    fs.writeFileSync(DAYS_BACKUP_FILE, JSON.stringify(days), "utf-8");
  } catch (err) {
    console.warn("Could not write local days backup file:", err);
  }
}

async function getDays(): Promise<DailyEntry[]> {
  if (daysLoaded) {
    return Array.from(daysCache.values()).map(d => JSON.parse(JSON.stringify(d)));
  }

  // 1. Check local backup file first to prevent costly Firestore collection scan
  const localDays = loadDaysFromFile();
  if (localDays && localDays.length > 0) {
    daysCache.clear();
    localDays.forEach(d => {
      if (d && d.id && d.date && !(d as any).test) {
        daysCache.set(d.id, JSON.parse(JSON.stringify(cleanObject(d))));
      }
    });
    daysLoaded = true;

    // Concurrently trigger background sync with Firestore if online to fetch newest days (e.g. recent dates)
    if (!isFirestoreReadQuotaExceeded) {
      withTimeout(getDocs(collection(db, "days")), 15000).then(snap => {
        let changed = false;
        snap.forEach(d => {
          const data = d.data() as DailyEntry;
          if (data && !(data as any).test && data.date) {
            const docId = data.id || d.id;
            data.id = docId;
            if (!daysCache.has(docId)) {
              daysCache.set(docId, JSON.parse(JSON.stringify(cleanObject(data))));
              changed = true;
            }
          }
        });
        if (changed) {
          saveDaysToFile(Array.from(daysCache.values()));
        }
      }).catch(e => console.warn("Background days sync notice:", e?.message || e));
    }

    return Array.from(daysCache.values()).map(d => JSON.parse(JSON.stringify(d)));
  }

  try {
    const snap = await withTimeout(getDocs(collection(db, "days")), 15000);
    const list: DailyEntry[] = [];
    daysCache.clear();
    snap.forEach((d) => {
      const data = d.data() as DailyEntry;
      if (data && !(data as any).test) {
        if (!data.id) {
          data.id = d.id;
        }
        if (data.date) {
          list.push(data);
          // Cache the deeply cleaned version
          daysCache.set(data.id, JSON.parse(JSON.stringify(cleanObject(data))));
        }
      }
    });
    if (list.length > 0) {
      saveDaysToFile(list);
    }
    daysLoaded = true;
    return list;
  } catch (err) {
    console.warn("Could not read days from Firestore, returning empty or cached:", err);
    daysLoaded = true;
    return Array.from(daysCache.values()).map(d => JSON.parse(JSON.stringify(d)));
  }
}

async function saveDays(days: DailyEntry[]): Promise<void> {
  try {
    const toWrite: { id: string; cleaned: any }[] = [];
    for (const d of days) {
      if (!d || !d.id) {
        console.warn("Skipping save for DailyEntry with missing or invalid ID:", d);
        continue;
      }
      const cleanedNew = cleanObject(d);
      const cached = daysCache.get(d.id);

      // If the cached version exists and is identical to the cleaned new version, SKIP the setDoc write!
      if (cached && isDeepEqual(cleanedNew, cached)) {
        continue;
      }
      toWrite.push({ id: d.id, cleaned: cleanedNew });
    }

    if (toWrite.length > 0) {
      console.log(`[Days Save] Persisting ${toWrite.length} modified/new DailyEntries`);
      // Update cache in-memory immediately
      toWrite.forEach((item) => {
        daysCache.set(item.id, JSON.parse(JSON.stringify(item.cleaned)));
      });
      // Persist to disk backup
      saveDaysToFile(Array.from(daysCache.values()));

      // Best effort write to Firestore with silent catch so permission errors don't crash stream
      await Promise.all(toWrite.map(async (item) => {
        try {
          await withTimeout(setDoc(doc(db, "days", item.id), item.cleaned), 4000);
        } catch {
          // Handled - local copy and in-memory cache are safe
        }
      }));
    }
    daysLoaded = true;
  } catch (err) {
    console.error("Error saving days:", err);
  }
}

async function deleteDay(id: string): Promise<void> {
  try {
    daysCache.delete(id);
    saveDaysToFile(Array.from(daysCache.values()));
    await deletePurchasesForDay(id);
    await deleteVegGrocRecordById(id);
    await deleteDoc(doc(db, "days", id));
  } catch (err) {
    console.error("Error deleting day from Firestore:", err);
  }
}

// In-memory cache and file persistence for installment invoices
const invoicesCache = new Map<string, InstallmentInvoice>();
let invoicesLoaded = false;

const INVOICES_BACKUP_DIR = path.join(process.cwd(), "data");
const INVOICES_BACKUP_FILE = path.join(INVOICES_BACKUP_DIR, "installment_invoices.json");

function loadInvoicesFromFile(): InstallmentInvoice[] {
  try {
    if (fs.existsSync(INVOICES_BACKUP_FILE)) {
      const content = fs.readFileSync(INVOICES_BACKUP_FILE, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn("Could not read local installment invoices backup file:", err);
  }
  return [];
}

function saveInvoicesToFile(invoices: InstallmentInvoice[]): void {
  try {
    if (!fs.existsSync(INVOICES_BACKUP_DIR)) {
      fs.mkdirSync(INVOICES_BACKUP_DIR, { recursive: true });
    }
    fs.writeFileSync(INVOICES_BACKUP_FILE, JSON.stringify(invoices, null, 2), "utf-8");
  } catch (err) {
    console.warn("Could not write local installment invoices backup file:", err);
  }
}

async function getInstallmentInvoices(): Promise<InstallmentInvoice[]> {
  if (invoicesLoaded) {
    return Array.from(invoicesCache.values()).map(inv => JSON.parse(JSON.stringify(inv)));
  }

  // 1. Primary: Load from local backup file if available (0ms, 0 Firestore reads)
  const localList = loadInvoicesFromFile();
  if (localList.length > 0) {
    invoicesCache.clear();
    localList.forEach((inv) => {
      if (inv && inv.id) {
        invoicesCache.set(inv.id, JSON.parse(JSON.stringify(cleanObject(inv))));
      }
    });
    invoicesLoaded = true;
    return localList;
  }

  // 2. Secondary: Read from doc(db, "settings", "installment_invoices")
  try {
    const snap = await getDoc(doc(db, "settings", "installment_invoices"));
    if (snap.exists()) {
      const data = snap.data();
      const list: InstallmentInvoice[] = Array.isArray(data?.list) ? data.list : [];
      invoicesCache.clear();
      list.forEach((inv) => {
        if (inv && inv.id) {
          invoicesCache.set(inv.id, JSON.parse(JSON.stringify(cleanObject(inv))));
        }
      });
      invoicesLoaded = true;
      saveInvoicesToFile(list);
      return list;
    }
  } catch (err: any) {
    console.warn("Could not read installment_invoices from Firestore settings, using local backup:", err?.message || err);
  }

  invoicesLoaded = true;
  return Array.from(invoicesCache.values()).map(inv => JSON.parse(JSON.stringify(inv)));
}

async function saveInstallmentInvoices(invoices: InstallmentInvoice[]): Promise<void> {
  // Update in-memory cache
  for (const inv of invoices) {
    if (!inv || !inv.id) continue;
    invoicesCache.set(inv.id, JSON.parse(JSON.stringify(cleanObject(inv))));
  }
  invoicesLoaded = true;

  const allInvoices = Array.from(invoicesCache.values());

  // 1. Save to local file backup
  saveInvoicesToFile(allInvoices);

  // 2. Save entire list to doc(db, "settings", "installment_invoices")
  try {
    await withTimeout(setDoc(doc(db, "settings", "installment_invoices"), {
      list: cleanObject(allInvoices),
      updatedAt: new Date().toISOString()
    }), 8000);
  } catch (err: any) {
    console.error("Error saving installment_invoices to Firestore (settings):", err?.message || err);
  }
}

async function deleteInstallmentInvoice(id: string): Promise<void> {
  invoicesCache.delete(id);
  const allInvoices = Array.from(invoicesCache.values());
  saveInvoicesToFile(allInvoices);

  try {
    await withTimeout(setDoc(doc(db, "settings", "installment_invoices"), {
      list: cleanObject(allInvoices),
      updatedAt: new Date().toISOString()
    }), 8000);
  } catch (err: any) {
    console.error("Error updating installment_invoices in Firestore:", err?.message || err);
  }
}

// In-memory cache and persistence for Vegetables and Grocery records (خضار وبقالة ومنظفات)
const vegGrocCache = new Map<string, VegGrocRecord>();
let vegGrocLoaded = false;
const VEG_GROC_BACKUP_FILE = path.join(process.cwd(), "data", "veg_groc_records.json");

function loadVegGrocFromFile(): VegGrocRecord[] {
  try {
    if (fs.existsSync(VEG_GROC_BACKUP_FILE)) {
      const content = fs.readFileSync(VEG_GROC_BACKUP_FILE, "utf-8");
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.warn("Could not read local veg_groc backup file:", err);
  }
  return [];
}

function saveVegGrocToFile(records: VegGrocRecord[]): void {
  try {
    const dir = path.dirname(VEG_GROC_BACKUP_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(VEG_GROC_BACKUP_FILE, JSON.stringify(records, null, 2), "utf-8");
  } catch (err) {
    console.warn("Could not write local veg_groc backup file:", err);
  }
}

async function getVegGrocRecords(): Promise<VegGrocRecord[]> {
  if (vegGrocLoaded) {
    return Array.from(vegGrocCache.values()).map(r => JSON.parse(JSON.stringify(r)));
  }

  const localList = loadVegGrocFromFile();
  if (localList.length > 0) {
    vegGrocCache.clear();
    localList.forEach(r => {
      if (r && r.id) {
        vegGrocCache.set(r.id, JSON.parse(JSON.stringify(cleanObject(r))));
      }
    });
    vegGrocLoaded = true;
    return localList;
  }

  try {
    const snap = await getDocs(collection(db, "veg_groc_records"));
    const list: VegGrocRecord[] = [];
    vegGrocCache.clear();
    snap.forEach((d) => {
      const data = d.data() as VegGrocRecord;
      if (data) {
        if (!data.id) data.id = d.id;
        list.push(data);
        vegGrocCache.set(data.id, data);
      }
    });
    vegGrocLoaded = true;
    saveVegGrocToFile(list);
    return list;
  } catch (err) {
    console.warn("Could not read veg_groc_records from Firestore, using local backup:", err);
    vegGrocLoaded = true;
    return [];
  }
}

async function getVegGrocRecord(branch: string, date: string): Promise<VegGrocRecord | null> {
  const records = await getVegGrocRecords();
  const id = `${branch}-${date}`;
  const found = records.find(r => r.id === id || (r.branch === branch && r.date === date));
  return found ? JSON.parse(JSON.stringify(found)) : null;
}

async function saveVegGrocRecord(record: VegGrocRecord): Promise<void> {
  vegGrocCache.set(record.id, JSON.parse(JSON.stringify(cleanObject(record))));
  const all = Array.from(vegGrocCache.values());
  saveVegGrocToFile(all);
  try {
    await setDoc(doc(db, "veg_groc_records", record.id), cleanObject(record));
  } catch (err) {
    console.error("Error saving veg_groc_record to Firestore:", err);
  }
}

async function deleteVegGrocRecordById(id: string): Promise<void> {
  vegGrocCache.delete(id);
  for (const [k, v] of vegGrocCache.entries()) {
    if (k === id || v.id === id) {
      vegGrocCache.delete(k);
    }
  }
  const all = Array.from(vegGrocCache.values());
  saveVegGrocToFile(all);
  try {
    await deleteDoc(doc(db, "veg_groc_records", id));
  } catch (err) {
    console.error("Error deleting veg_groc_record from Firestore:", err);
  }
}

async function deleteVegGrocRecord(branch: string, date: string): Promise<void> {
  const id = `${branch}-${date}`;
  await deleteVegGrocRecordById(id);
  for (const [k, v] of vegGrocCache.entries()) {
    if ((v.branch === branch && v.date === date) || v.id === id) {
      vegGrocCache.delete(k);
    }
  }
  const all = Array.from(vegGrocCache.values());
  saveVegGrocToFile(all);
}

async function getDiesels(): Promise<SharedDiesel[]> {
  if (dieselsLoaded) {
    return Array.from(dieselsCache.values()).map(b => JSON.parse(JSON.stringify(b)));
  }

  // 1. Primary: Local backup (0 reads)
  if (hasBackupJson("diesel_backup.json")) {
    const local = readBackupJson<SharedDiesel[]>("diesel_backup.json", []);
    dieselsCache.clear();
    local.forEach(d => {
      if (d && d.id) {
        dieselsCache.set(d.id, JSON.parse(JSON.stringify(cleanObject(d))));
      }
    });
    dieselsLoaded = true;
    return Array.from(dieselsCache.values()).map(b => JSON.parse(JSON.stringify(b)));
  }

  if (isFirestoreReadQuotaExceeded) {
    dieselsLoaded = true;
    writeBackupJson("diesel_backup.json", []);
    return [];
  }

  try {
    const snap = await getDocs(collection(db, "diesel"));
    const list: SharedDiesel[] = [];
    dieselsCache.clear();
    snap.forEach((d) => {
      const data = d.data() as SharedDiesel;
      if (data) {
        if (!data.id) {
          data.id = d.id;
        }
        list.push(data);
        dieselsCache.set(data.id, JSON.parse(JSON.stringify(cleanObject(data))));
      }
    });
    dieselsLoaded = true;
    writeBackupJson("diesel_backup.json", list);
    return list;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not read diesels from Firestore, using cached/empty:", err);
    dieselsLoaded = true;
    writeBackupJson("diesel_backup.json", Array.from(dieselsCache.values()));
    return Array.from(dieselsCache.values()).map(b => JSON.parse(JSON.stringify(b)));
  }
}

async function saveDiesels(bills: SharedDiesel[]): Promise<void> {
  try {
    const toWrite: { id: string; cleaned: any }[] = [];
    for (const b of bills) {
      if (!b || !b.id) {
        console.warn("Skipping save for Diesel with missing or invalid ID:", b);
        continue;
      }
      const cleanedNew = cleanObject(b);
      const cached = dieselsCache.get(b.id);

      if (cached && isDeepEqual(cleanedNew, cached)) {
        continue;
      }
      toWrite.push({ id: b.id, cleaned: cleanedNew });
    }

    if (toWrite.length > 0) {
      console.log(`[Firestore Optimization] Concurrently saving ${toWrite.length} modified/new SharedDiesels`);
      toWrite.forEach(item => {
        dieselsCache.set(item.id, JSON.parse(JSON.stringify(item.cleaned)));
      });
      writeBackupJson("diesel_backup.json", Array.from(dieselsCache.values()));
      await Promise.all(toWrite.map(async (item) => {
        try {
          await withTimeout(setDoc(doc(db, "diesel", item.id), item.cleaned), 4000);
        } catch (err) {
          checkFirestoreError(err);
        }
      }));
    }
    dieselsLoaded = true;
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving diesels to Firestore:", err);
  }
}

const INVOICE_IMAGES_DIR = path.join(DATA_BACKUP_DIR, "invoice_images");
if (!fs.existsSync(INVOICE_IMAGES_DIR)) {
  try {
    fs.mkdirSync(INVOICE_IMAGES_DIR, { recursive: true });
  } catch {}
}

const FIRESTORE_IMAGE_CHUNK_SIZE = 700000; // ~700 KB per chunk, safely below Firestore 1,048,576 byte document limit

function getSafeInvoiceId(id: string): string {
  return String(id).replace(/[^a-zA-Z0-9._-]/g, "_");
}

function getInvoiceImagePath(id: string): string {
  return path.join(INVOICE_IMAGES_DIR, `${getSafeInvoiceId(id)}.img`);
}

function getInvoiceChunkDocId(id: string, chunkIndex: number): string {
  return `${getSafeInvoiceId(id)}__chunk_${chunkIndex}`;
}

async function saveInvoiceImageChunksToFirestore(id: string, rawImage: string, prevChunksCount = 0): Promise<number> {
  if (!db || !rawImage || rawImage.length === 0) return 0;
  const totalChunks = Math.ceil(rawImage.length / FIRESTORE_IMAGE_CHUNK_SIZE);
  const nowIso = new Date().toISOString();
  const writes: Promise<void>[] = [];
  for (let idx = 0; idx < totalChunks; idx++) {
    const chunkData = rawImage.slice(idx * FIRESTORE_IMAGE_CHUNK_SIZE, (idx + 1) * FIRESTORE_IMAGE_CHUNK_SIZE);
    writes.push(
      setDoc(doc(db, "tax_invoice_images", getInvoiceChunkDocId(id, idx)), {
        invoiceId: id,
        chunkIndex: idx,
        totalChunks,
        data: chunkData,
        updatedAt: nowIso
      })
    );
  }
  for (let idx = totalChunks; idx < prevChunksCount; idx++) {
    writes.push(deleteDoc(doc(db, "tax_invoice_images", getInvoiceChunkDocId(id, idx))).catch(() => {}));
  }
  await Promise.all(writes);
  return totalChunks;
}

async function readInvoiceImageFromFirestore(id: string): Promise<string> {
  if (!db || isFirestoreReadQuotaExceeded) return "";
  try {
    const firstSnap = await withTimeout(getDoc(doc(db, "tax_invoice_images", getInvoiceChunkDocId(id, 0))), 8000);
    if (firstSnap.exists()) {
      const firstData = firstSnap.data() as any;
      const totalChunks = Number(firstData?.totalChunks || 1);
      if (totalChunks <= 1) {
        return String(firstData?.data || "");
      }
      const restPromises = [];
      for (let idx = 1; idx < totalChunks; idx++) {
        restPromises.push(withTimeout(getDoc(doc(db, "tax_invoice_images", getInvoiceChunkDocId(id, idx))), 8000));
      }
      const restSnaps = await Promise.all(restPromises);
      let combined = String(firstData?.data || "");
      for (const s of restSnaps) {
        if (!s.exists()) return "";
        combined += String((s.data() as any)?.data || "");
      }
      return combined;
    }
  } catch (err) {
    console.warn(`Error reading chunked invoice image for ${id}:`, err);
  }
  return "";
}

async function deleteInvoiceImageChunksFromFirestore(id: string, knownChunksCount = 0): Promise<void> {
  if (!db) return;
  try {
    let totalToDelete = knownChunksCount;
    if (totalToDelete <= 0) {
      const firstSnap = await withTimeout(getDoc(doc(db, "tax_invoice_images", getInvoiceChunkDocId(id, 0))), 5000).catch(() => null);
      if (firstSnap && firstSnap.exists()) {
        totalToDelete = Number((firstSnap.data() as any)?.totalChunks || 1);
      }
    }
    if (totalToDelete > 0) {
      const deletions: Promise<void>[] = [];
      for (let idx = 0; idx < totalToDelete; idx++) {
        deletions.push(deleteDoc(doc(db, "tax_invoice_images", getInvoiceChunkDocId(id, idx))).catch(() => {}));
      }
      await Promise.all(deletions);
    }
  } catch (err) {
    console.warn(`Error deleting chunked invoice image for ${id}:`, err);
  }
}

function writeInvoiceImage(id: string, rawImage: string | undefined | null): void {
  try {
    const filePath = getInvoiceImagePath(id);
    if (rawImage && typeof rawImage === "string" && rawImage.length > 0) {
      fs.writeFileSync(filePath, rawImage, "utf-8");
    } else if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {}
}

function readInvoiceImage(id: string): string {
  try {
    const filePath = getInvoiceImagePath(id);
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf-8");
    }
  } catch {}
  return "";
}

function stripInvoiceImageForCache(inv: any): any {
  const copy = { ...inv };
  if (copy.status === "approved") {
    if (copy.id) writeInvoiceImage(copy.id, "");
    copy.hasImage = false;
    copy.imageChunks = 0;
    copy.rawImage = "";
    copy.fileType = "";
    return copy;
  }
  if (copy.rawImage && typeof copy.rawImage === "string" && copy.rawImage.length > 0) {
    writeInvoiceImage(copy.id, copy.rawImage);
    copy.hasImage = true;
    copy.rawImage = "";
  } else {
    copy.hasImage = Boolean(copy.hasImage || (copy.id && fs.existsSync(getInvoiceImagePath(copy.id))));
    copy.rawImage = "";
  }
  return copy;
}

function seedTaxInvoicesFromLocalBackup(): boolean {
  if (hasBackupJson("tax_invoices_backup.json")) {
    const local = readBackupJson<TaxInvoice[]>("tax_invoices_backup.json", []);
    if (local && local.length > 0) {
      taxInvoicesCache.clear();
      let hadEmbeddedImages = false;
      local.forEach(inv => {
        if (inv && inv.id && !(inv as any).test && !String(inv.id).startsWith("test_perm") && (inv.date || inv.invoice_date)) {
          if (inv.rawImage && inv.rawImage.length > 0) hadEmbeddedImages = true;
          taxInvoicesCache.set(inv.id, stripInvoiceImageForCache(cleanObject(inv)));
        }
      });
      if (hadEmbeddedImages) {
        writeBackupJson("tax_invoices_backup.json", Array.from(taxInvoicesCache.values()));
      }
      taxInvoicesLoaded = true;
      return true;
    }
  }
  return false;
}

async function getTaxInvoices(forceRefresh = false): Promise<TaxInvoice[]> {
  // Always ensure in-memory cache is seeded from local backup if empty, even when forceRefresh is true
  if (taxInvoicesCache.size === 0) {
    seedTaxInvoicesFromLocalBackup();
  }

  if (taxInvoicesLoaded && !forceRefresh) {
    return Array.from(taxInvoicesCache.values());
  }

  // Cooldown: if we just synced from Firestore within the last 5 seconds, reuse cache instead of rescanning
  if (forceRefresh && lastTaxInvoicesSyncAt > 0 && Date.now() - lastTaxInvoicesSyncAt < 5000 && taxInvoicesCache.size > 0) {
    return Array.from(taxInvoicesCache.values());
  }

  if (isFirestoreReadQuotaExceeded) {
    taxInvoicesLoaded = true;
    return Array.from(taxInvoicesCache.values());
  }

  // Deduplicate concurrent full-collection Firestore reads
  if (inFlightTaxInvoicesPromise) {
    return inFlightTaxInvoicesPromise;
  }

  inFlightTaxInvoicesPromise = (async () => {
    try {
      const snap = await withTimeout(getDocs(collection(db, "tax_invoices")), 30000);
      const list: TaxInvoice[] = [];
      const itemsToPersist: TaxInvoice[] = [];
      taxInvoicesCache.clear();
      snap.forEach((d) => {
        if (d.id.startsWith("test_perm") || d.id.startsWith("test-connection")) {
          deleteDoc(doc(db, "tax_invoices", d.id)).catch(() => {});
          return;
        }
        const data = d.data() as any;
        if (data && !data.test && (data.date || data.invoice_date)) {
          if (!data.id) {
            data.id = d.id;
          }
          if (Array.isArray(data.items)) {
            let wasModified = false;
            data.items = data.items.map((it: any) => {
              let itemName = String(it.name || it.product_name || "").trim();
              let itemCat = String(it.category || "").trim();
              if (!itemName && itemCat) {
                wasModified = true;
                itemName = itemCat;
                itemCat = "";
              }
              return {
                ...it,
                name: itemName,
                category: itemCat
              };
            });
            if (wasModified) {
              itemsToPersist.push(data);
            }
          }
          const stripped = stripInvoiceImageForCache(cleanObject(data));
          list.push(stripped as TaxInvoice);
          taxInvoicesCache.set(data.id, stripped);
        }
      });
      writeBackupJson("tax_invoices_backup.json", list);
      lastTaxInvoicesSyncAt = Date.now();
      if (itemsToPersist.length > 0) {
        saveTaxInvoices(itemsToPersist).catch(e => console.error("Error auto-fixing invoice item categories:", e));
      }
      taxInvoicesLoaded = true;
      return list;
    } catch (err) {
      checkFirestoreError(err);
      console.warn("Could not read tax invoices from Firestore, returning cached:", err);
      taxInvoicesLoaded = true;
      return Array.from(taxInvoicesCache.values());
    } finally {
      inFlightTaxInvoicesPromise = null;
    }
  })();

  return inFlightTaxInvoicesPromise;
}

async function saveTaxInvoices(invoices: TaxInvoice[]): Promise<void> {
  try {
    const toWrite: {
      id: string;
      firestoreMeta: any;
      cachePayload: any;
      rawImageToPersist: string;
      shouldDeleteCloudImage: boolean;
      prevChunksCount: number;
    }[] = [];

    for (const i of invoices) {
      if (!i || !i.id) {
        console.warn("Skipping save for TaxInvoice with missing or invalid ID:", i);
        continue;
      }
      const cleanedNew = cleanObject(i);
      const isApproved = cleanedNew.status === "approved";
      const cached = taxInvoicesCache.get(i.id) as any;
      const prevImg = readInvoiceImage(i.id);
      const prevChunksCount = Number(cached?.imageChunks || 0);
      const newImg = isApproved ? "" : (typeof cleanedNew.rawImage === "string" ? cleanedNew.rawImage : "");
      const hasImage = !isApproved && Boolean(newImg.length > 0 || cleanedNew.hasImage);
      const expectedChunks = hasImage
        ? (newImg.length > 0 ? Math.ceil(newImg.length / FIRESTORE_IMAGE_CHUNK_SIZE) : prevChunksCount)
        : 0;

      // Always keep tax_invoices documents lightweight (never store rawImage inside tax_invoices)
      const firestoreMeta = {
        ...cleanedNew,
        rawImage: "",
        fileType: isApproved ? "" : (cleanedNew.fileType || ""),
        hasImage,
        imageChunks: expectedChunks
      };

      const cacheCandidate = { ...firestoreMeta };
      const hadPrevImage = Boolean(cached?.hasImage || prevChunksCount > 0 || prevImg.length > 0);
      const imageChanged = newImg !== prevImg;

      if (cached && isDeepEqual(cacheCandidate, cached) && !imageChanged && !(isApproved && hadPrevImage)) {
        continue;
      }

      toWrite.push({
        id: i.id,
        firestoreMeta,
        cachePayload: cacheCandidate,
        rawImageToPersist: (!isApproved && newImg.length > 0 && (imageChanged || prevChunksCount === 0)) ? newImg : "",
        shouldDeleteCloudImage: (isApproved || !hasImage) && hadPrevImage,
        prevChunksCount
      });
    }

    if (toWrite.length > 0) {
      console.log(`[Firestore Optimization] Concurrently saving ${toWrite.length} modified/new TaxInvoices`);
      toWrite.forEach(item => {
        writeInvoiceImage(item.id, item.cachePayload.hasImage ? (item.rawImageToPersist || readInvoiceImage(item.id)) : "");
        taxInvoicesCache.set(item.id, item.cachePayload);
      });
      writeBackupJson("tax_invoices_backup.json", Array.from(taxInvoicesCache.values()));
      await Promise.all(toWrite.map(async (item) => {
        try {
          if (item.shouldDeleteCloudImage) {
            await deleteInvoiceImageChunksFromFirestore(item.id, item.prevChunksCount);
          } else if (item.rawImageToPersist) {
            const actualChunks = await saveInvoiceImageChunksToFirestore(item.id, item.rawImageToPersist, item.prevChunksCount);
            item.firestoreMeta.imageChunks = actualChunks;
            item.cachePayload.imageChunks = actualChunks;
            taxInvoicesCache.set(item.id, item.cachePayload);
          }
        } catch (imgErr) {
          console.warn("Error syncing temporary tax invoice image chunks to Firestore:", imgErr);
        }

        try {
          await setDoc(doc(db, "tax_invoices", item.id), item.firestoreMeta);
        } catch (e) {
          console.warn("Error persisting tax invoice to Firestore:", e);
        }
      }));
    }
    taxInvoicesLoaded = true;
  } catch (err) {
    console.error("Error saving tax invoices to Firestore:", err);
  }
}

async function deleteTaxInvoice(id: string): Promise<void> {
  try {
    const cached = taxInvoicesCache.get(id) as any;
    const prevChunksCount = Number(cached?.imageChunks || 0);
    const hadImage = Boolean(cached?.hasImage || prevChunksCount > 0 || readInvoiceImage(id).length > 0);
    taxInvoicesCache.delete(id);
    writeInvoiceImage(id, "");
    writeBackupJson("tax_invoices_backup.json", Array.from(taxInvoicesCache.values()));
    await Promise.all([
      deleteDoc(doc(db, "tax_invoices", id)),
      hadImage ? deleteInvoiceImageChunksFromFirestore(id, prevChunksCount) : Promise.resolve()
    ]);
  } catch (err) {
    console.error("Error deleting tax invoice from Firestore:", err);
  }
}

interface TaxCompany {
  id: string;
  name: string;
}

const taxCompaniesCache = new Map<string, TaxCompany>();
let taxCompaniesLoaded = false;

async function getTaxRegisteredCompanies(forceRefresh = false): Promise<TaxCompany[]> {
  if (taxCompaniesLoaded && !forceRefresh && taxCompaniesCache.size > 0) {
    return Array.from(taxCompaniesCache.values()).sort((a, b) => (a.name || "").localeCompare(b.name || "", "ar"));
  }

  // 1. Primary: Local backup (0 reads) IF IT HAS VALID DATA
  if (hasBackupJson("tax_companies_backup.json") && !forceRefresh) {
    const local = readBackupJson<TaxCompany[]>("tax_companies_backup.json", []);
    if (Array.isArray(local) && local.length > 0) {
      taxCompaniesCache.clear();
      local.forEach(c => {
        if (c && c.id && c.name && c.name.trim()) taxCompaniesCache.set(c.id, c);
      });
      if (taxCompaniesCache.size > 0) {
        taxCompaniesLoaded = true;
        return Array.from(taxCompaniesCache.values()).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ar"));
      }
    }
  }

  try {
    const snap = await getDocs(collection(db, "tax_registered_companies"));
    const list: TaxCompany[] = [];
    taxCompaniesCache.clear();
    const existingNames = new Set<string>();

    snap.forEach((d) => {
      const data = d.data() as Partial<TaxCompany>;
      if (data && typeof data.name === "string" && data.name.trim() && data.name.trim() !== "فاتورة" && !(data as any).test) {
        const item: TaxCompany = {
          id: data.id || d.id,
          name: data.name.trim(),
        };
        list.push(item);
        taxCompaniesCache.set(item.id, item);
        existingNames.add(item.name.trim());
      }
    });

    // Also populate with any company names from existing tax invoices
    const invoices = await getTaxInvoices();
    for (const inv of invoices) {
      if (inv.company && typeof inv.company === "string" && inv.company.trim()) {
        const cname = inv.company.trim();
        if (!existingNames.has(cname)) {
          existingNames.add(cname);
          const id = `comp-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
          const comp: TaxCompany = { id, name: cname };
          list.push(comp);
          taxCompaniesCache.set(comp.id, comp);
          // Persist to Firestore asynchronously without blocking
          setDoc(doc(db, "tax_registered_companies", id), comp).catch(() => {});
        }
      }
    }

    list.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ar"));
    writeBackupJson("tax_companies_backup.json", list);
    taxCompaniesLoaded = true;
    return list;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not load tax companies from Firestore, checking invoices cache:", err);
    // Fallback: extract from invoices cache
    const invoices = await getTaxInvoices();
    const list: TaxCompany[] = [];
    const seen = new Set<string>();
    invoices.forEach((inv, idx) => {
      if (inv.company && typeof inv.company === "string" && inv.company.trim()) {
        const cname = inv.company.trim();
        if (!seen.has(cname)) {
          seen.add(cname);
          const comp: TaxCompany = { id: `comp-inv-${idx}`, name: cname };
          list.push(comp);
          taxCompaniesCache.set(comp.id, comp);
        }
      }
    });
    list.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ar"));
    taxCompaniesLoaded = true;
    writeBackupJson("tax_companies_backup.json", list);
    return list;
  }
}

async function saveTaxRegisteredCompany(company: TaxCompany): Promise<void> {
  taxCompaniesCache.set(company.id, company);
  taxCompaniesLoaded = true;
  writeBackupJson("tax_companies_backup.json", Array.from(taxCompaniesCache.values()));
  try {
    await setDoc(doc(db, "tax_registered_companies", company.id), cleanObject(company));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving tax registered company to Firestore:", err);
  }
}

async function deleteTaxRegisteredCompany(id: string): Promise<void> {
  taxCompaniesCache.delete(id);
  writeBackupJson("tax_companies_backup.json", Array.from(taxCompaniesCache.values()));
  try {
    await deleteDoc(doc(db, "tax_registered_companies", id));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error deleting tax registered company from Firestore:", err);
  }
}

const taxCashCache = new Map<string, TaxCashEntry>();
let taxCashLoaded = false;

async function getTaxCashList(forceRefresh = false): Promise<TaxCashEntry[]> {
  if (taxCashLoaded && !forceRefresh) {
    return Array.from(taxCashCache.values());
  }

  // 1. Primary: Local backup (0 reads)
  if (hasBackupJson("tax_cash_backup.json") && !forceRefresh) {
    const local = readBackupJson<TaxCashEntry[]>("tax_cash_backup.json", []);
    taxCashCache.clear();
    local.forEach(r => {
      if (r && r.id) taxCashCache.set(r.id, r);
    });
    taxCashLoaded = true;
    return Array.from(taxCashCache.values());
  }

  if (isFirestoreReadQuotaExceeded && !forceRefresh) {
    taxCashLoaded = true;
    writeBackupJson("tax_cash_backup.json", []);
    return [];
  }

  try {
    const snap = await getDoc(doc(db, "settings", "tax_cash_records"));
    if (snap.exists()) {
      const data = snap.data();
      taxCashCache.clear();
      if (data && data.records && typeof data.records === "object") {
        Object.values(data.records).forEach((r: any) => {
          if (r && r.id) {
            taxCashCache.set(r.id, r);
          }
        });
      }
      writeBackupJson("tax_cash_backup.json", Array.from(taxCashCache.values()));
    }
    taxCashLoaded = true;
    return Array.from(taxCashCache.values());
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not read tax_cash from Firestore, using cached:", err);
    taxCashLoaded = true;
    return Array.from(taxCashCache.values());
  }
}

async function saveTaxCashRecord(entry: TaxCashEntry): Promise<TaxCashEntry> {
  const docId = entry.id || `${entry.branch}_${entry.date}`;
  const cleaned: TaxCashEntry = {
    id: docId,
    branch: entry.branch,
    date: entry.date,
    cash: typeof entry.cash === "number" ? entry.cash : (parseFloat(String(entry.cash)) || 0),
    updatedAt: new Date().toISOString()
  };
  taxCashCache.set(docId, cleaned);
  writeBackupJson("tax_cash_backup.json", Array.from(taxCashCache.values()));
  
  const recordsObj: Record<string, TaxCashEntry> = {};
  taxCashCache.forEach((val, key) => {
    recordsObj[key] = val;
  });

  try {
    await setDoc(doc(db, "settings", "tax_cash_records"), {
      records: recordsObj,
      lastUpdated: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving tax_cash to Firestore settings:", err);
  }
  return cleaned;
}

async function deleteTaxCashRecord(docId: string): Promise<void> {
  taxCashCache.delete(docId);
  writeBackupJson("tax_cash_backup.json", Array.from(taxCashCache.values()));
  const recordsObj: Record<string, TaxCashEntry> = {};
  taxCashCache.forEach((val, key) => {
    recordsObj[key] = val;
  });
  try {
    await setDoc(doc(db, "settings", "tax_cash_records"), {
      records: recordsObj,
      lastUpdated: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error deleting tax_cash from Firestore settings:", err);
  }
}

const bakeryCache = new Map<string, BakeryEntry>();
let bakeryLoaded = false;

async function getBakeryEntries(): Promise<BakeryEntry[]> {
  if (bakeryLoaded) {
    return Array.from(bakeryCache.values());
  }

  // 1. Primary: Local backup (0 reads)
  if (hasBackupJson("bakery_backup.json")) {
    const local = readBackupJson<BakeryEntry[]>("bakery_backup.json", []);
    bakeryCache.clear();
    local.forEach(b => {
      if (b && b.id) bakeryCache.set(b.id, b);
    });
    bakeryLoaded = true;
    return Array.from(bakeryCache.values());
  }

  if (isFirestoreReadQuotaExceeded) {
    bakeryLoaded = true;
    writeBackupJson("bakery_backup.json", []);
    return [];
  }

  try {
    const snap = await getDocs(collection(db, "bakery_entries"));
    const list: BakeryEntry[] = [];
    bakeryCache.clear();
    snap.forEach((d) => {
      const data = d.data() as BakeryEntry;
      if (data) {
        if (!data.id) data.id = d.id;
        list.push(data);
        bakeryCache.set(data.id, data);
      }
    });
    writeBackupJson("bakery_backup.json", list);
    bakeryLoaded = true;
    return list;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not read bakery entries from Firestore, using cached:", err);
    bakeryLoaded = true;
    writeBackupJson("bakery_backup.json", Array.from(bakeryCache.values()));
    return Array.from(bakeryCache.values());
  }
}

async function saveBakeryEntry(entry: BakeryEntry): Promise<void> {
  bakeryCache.set(entry.id, entry);
  bakeryLoaded = true;
  writeBackupJson("bakery_backup.json", Array.from(bakeryCache.values()));
  try {
    await withTimeout(setDoc(doc(db, "bakery_entries", entry.id), cleanObject(entry)));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving bakery entry to Firestore:", err);
  }
}

async function deleteBakeryEntry(id: string): Promise<void> {
  bakeryCache.delete(id);
  writeBackupJson("bakery_backup.json", Array.from(bakeryCache.values()));
  try {
    await deleteDoc(doc(db, "bakery_entries", id));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error deleting bakery entry from Firestore:", err);
  }
}

const drinksCache = new Map<string, DrinksEntry>();
let drinksLoaded = false;

async function getDrinksEntries(): Promise<DrinksEntry[]> {
  if (drinksLoaded) {
    return Array.from(drinksCache.values());
  }

  // 1. Primary: Local backup (0 reads)
  if (hasBackupJson("drinks_backup.json")) {
    const local = readBackupJson<DrinksEntry[]>("drinks_backup.json", []);
    drinksCache.clear();
    local.forEach(d => {
      if (d && d.id) drinksCache.set(d.id, d);
    });
    drinksLoaded = true;
    return Array.from(drinksCache.values());
  }

  if (isFirestoreReadQuotaExceeded) {
    drinksLoaded = true;
    writeBackupJson("drinks_backup.json", []);
    return [];
  }

  try {
    const snap = await getDocs(collection(db, "drinks_entries"));
    const list: DrinksEntry[] = [];
    drinksCache.clear();
    snap.forEach((d) => {
      const data = d.data() as DrinksEntry;
      if (data) {
        if (!data.id) data.id = d.id;
        list.push(data);
        drinksCache.set(data.id, data);
      }
    });
    writeBackupJson("drinks_backup.json", list);
    drinksLoaded = true;
    return list;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not read drinks entries from Firestore, using cached:", err);
    drinksLoaded = true;
    writeBackupJson("drinks_backup.json", Array.from(drinksCache.values()));
    return Array.from(drinksCache.values());
  }
}

async function saveDrinksEntry(entry: DrinksEntry): Promise<void> {
  drinksCache.set(entry.id, entry);
  drinksLoaded = true;
  writeBackupJson("drinks_backup.json", Array.from(drinksCache.values()));
  try {
    await withTimeout(setDoc(doc(db, "drinks_entries", entry.id), cleanObject(entry)));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving drinks entry to Firestore:", err);
  }
}

async function deleteDrinksEntry(id: string): Promise<void> {
  drinksCache.delete(id);
  writeBackupJson("drinks_backup.json", Array.from(drinksCache.values()));
  try {
    await deleteDoc(doc(db, "drinks_entries", id));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error deleting drinks entry from Firestore:", err);
  }
}

const DEFAULT_DRINK_PRICES = {
  pepsi: 2.5,
  sevenup: 2.5,
  dew: 2.5,
  citrus: 2.5,
  pepsi_diet: 2.0,
  sevenup_diet: 2.0,
  dew_diet: 2.0,
  citrus_diet: 2.0
};

let cachedDrinkPrices: Record<string, number> | null = null;

async function getDrinkPrices(): Promise<Record<string, number>> {
  if (cachedDrinkPrices) return { ...cachedDrinkPrices };

  if (hasBackupJson("drink_prices_backup.json")) {
    const local = readBackupJson<Record<string, number> | null>("drink_prices_backup.json", null);
    if (local) {
      cachedDrinkPrices = { ...DEFAULT_DRINK_PRICES, ...local };
      return { ...cachedDrinkPrices };
    }
  }

  if (isFirestoreReadQuotaExceeded) {
    cachedDrinkPrices = { ...DEFAULT_DRINK_PRICES };
    writeBackupJson("drink_prices_backup.json", cachedDrinkPrices);
    return cachedDrinkPrices;
  }

  try {
    const snap = await getDoc(doc(db, "settings", "drink_prices"));
    if (snap.exists()) {
      cachedDrinkPrices = { ...DEFAULT_DRINK_PRICES, ...snap.data() };
      writeBackupJson("drink_prices_backup.json", cachedDrinkPrices);
      return { ...cachedDrinkPrices };
    }
    cachedDrinkPrices = { ...DEFAULT_DRINK_PRICES };
    writeBackupJson("drink_prices_backup.json", cachedDrinkPrices);
    return cachedDrinkPrices;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Error reading drink prices from Firestore, using defaults:", err);
    cachedDrinkPrices = { ...DEFAULT_DRINK_PRICES };
    writeBackupJson("drink_prices_backup.json", cachedDrinkPrices);
    return DEFAULT_DRINK_PRICES;
  }
}

async function saveDrinkPrices(prices: Record<string, number>): Promise<void> {
  cachedDrinkPrices = { ...DEFAULT_DRINK_PRICES, ...prices };
  writeBackupJson("drink_prices_backup.json", cachedDrinkPrices);
  try {
    await withTimeout(setDoc(doc(db, "settings", "drink_prices"), cleanObject(prices)));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving drink prices to Firestore:", err);
  }
}

async function getPurchases(): Promise<Purchase[]> {
  if (purchasesLoaded) {
    return Array.from(purchasesCache.values()).map(p => JSON.parse(JSON.stringify(p)));
  }

  // 1. Check local backup first if available and has items
  if (hasBackupJson("purchases_backup.json")) {
    const local = readBackupJson<Purchase[]>("purchases_backup.json", []);
    if (local && local.length > 0) {
      purchasesCache.clear();
      local.forEach(p => {
        if (p && p.id && !(p as any).test && !String(p.id).startsWith("test_perm")) {
          if (!p.date) p.date = new Date().toISOString().split("T")[0];
          purchasesCache.set(p.id, JSON.parse(JSON.stringify(cleanObject(p))));
        }
      });
      purchasesLoaded = true;
      return Array.from(purchasesCache.values()).map(p => JSON.parse(JSON.stringify(p)));
    }
  }

  try {
    const snap = await withTimeout(getDocs(collection(db, "purchases")), 25000);
    const list: Purchase[] = [];
    purchasesCache.clear();
    snap.forEach((d) => {
      if (d.id.startsWith("test_perm") || d.id.startsWith("test-connection")) {
        deleteDoc(doc(db, "purchases", d.id)).catch(() => {});
        return;
      }
      const data = d.data() as any;
      if (data && !data.test && (data.name || data.price !== undefined)) {
        if (!data.id) {
          data.id = d.id;
        }
        if (!data.date) {
          data.date = new Date().toISOString().split("T")[0];
        }
        list.push(data as Purchase);
        purchasesCache.set(data.id, JSON.parse(JSON.stringify(cleanObject(data))));
      }
    });
    writeBackupJson("purchases_backup.json", list);
    purchasesLoaded = true;
    return list;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Could not read purchases from Firestore, using cached:", err);
    purchasesLoaded = true;
    return Array.from(purchasesCache.values()).map(p => JSON.parse(JSON.stringify(p)));
  }
}

async function savePurchase(p: Purchase): Promise<void> {
  try {
    const cleanedNew = cleanObject(p);
    const cached = purchasesCache.get(p.id);
    if (cached && isDeepEqual(cleanedNew, cached)) {
      return;
    }
    purchasesCache.set(p.id, JSON.parse(JSON.stringify(cleanedNew)));
    purchasesLoaded = true;
    writeBackupJson("purchases_backup.json", Array.from(purchasesCache.values()));
    try {
      await withTimeout(setDoc(doc(db, "purchases", p.id), cleanedNew), 4000);
    } catch (err) {
      checkFirestoreError(err);
      // Memory cache and local backup are safe
    }
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving purchase to Firestore:", err);
  }
}

async function deletePurchase(id: string): Promise<void> {
  try {
    purchasesCache.delete(id);
    writeBackupJson("purchases_backup.json", Array.from(purchasesCache.values()));
    await deleteDoc(doc(db, "purchases", id));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error deleting purchase from Firestore:", err);
  }
}

async function deletePurchasesForDay(dayId: string) {
  try {
    const decodedId = decodeURIComponent(dayId).trim();
    const allPurchases = await getPurchases();
    const toDelete = allPurchases.filter(p => {
      const isStart = (p.id && (p.id.startsWith(`pur-${dayId}-`) || p.id.startsWith(`pur-${decodedId}-`))) || false;
      const isHeaderMatch = p.invoiceId === dayId || p.invoiceId === decodedId || (p.invoiceId?.trim() === decodedId);
      return isStart || isHeaderMatch;
    });
    // Run deletions concurrently to maximize network and Firestore performance (massively reducing lags)
    await Promise.all(toDelete.map(p => deletePurchase(p.id)));
  } catch (err) {
    console.error("Error deleting day purchases:", err);
  }
}

function normalizeArabicString(str: string): string {
  if (!str) return "";
  let s = str.trim().toLowerCase();
  
  // 1. Remove Harakat (diacritics)
  s = s.replace(/[\u064B-\u0652]/g, "");
  
  // 2. Normalize Hamzas to Alif
  s = s.replace(/[أإآ]/g, "ا");
  
  // 3. Normalize other characters
  s = s.replace(/ة/g, "ه");
  s = s.replace(/ى/g, "ي");
  s = s.replace(/ؤ/g, "ء");
  s = s.replace(/ئ/g, "ء");
  
  // 4. Remove Al- prefix at boundaries safely (only if word length > 3 to not ruin words like ال)
  // e.g. replace "البيت" with "بيت", but "ال" remains "ال" or "اله" stays "اله"
  s = s.replace(/\bال([\u0600-\u06FF]{3,})/g, "$1");
  s = s.replace(/^ال([\u0600-\u06FF]{3,})/g, "$1");
  
  // 5. Remove non-alphanumeric characters but keep spaces and Arabic letters/numbers
  s = s.replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, "");
  
  // 6. Collapse multiple spaces
  s = s.replace(/\s+/g, " ");
  
  return s.trim();
}

async function deletePurchasesForInvoice(invoiceId: string) {
  try {
    const decodedId = decodeURIComponent(invoiceId).trim();
    const allPurchases = await getPurchases();
    const toDelete = allPurchases.filter(p => {
      if (!p.invoiceId) return false;
      const pInvId = p.invoiceId.trim();
      return pInvId === invoiceId || 
             pInvId === decodedId || 
             pInvId.toLowerCase() === invoiceId.toLowerCase() || 
             pInvId.toLowerCase() === decodedId.toLowerCase();
    });
    // Run deletions concurrently to maximize network and Firestore performance (massively reducing lags)
    await Promise.all(toDelete.map(p => deletePurchase(p.id)));
  } catch (err) {
    console.error("Error deleting invoice purchases:", err);
  }
}

function getConsolidatedProductName(name: string): string {
  if (!name) return "";
  const norm = normalizeArabicString(name);
  if (norm.includes("غاز") || norm.includes("gas")) return "غاز";
  if (norm.includes("خضار") || norm.includes("خضروات") || norm.includes("vegetable")) return "خضار";
  if (norm.includes("خبز") || norm.includes("عجين") || norm.includes("bread")) return "خبز";
  if (norm.includes("بقاله") || norm.includes("سوبرماركت") || norm.includes("grocery")) return "بقالة";
  if (norm.includes("ديزل") || norm.includes("diesel")) return "ديزل";
  return name.trim();
}

async function addNewPurchaseInServer(data: Omit<Purchase, "id">): Promise<Purchase> {
  const allPurchases = await getPurchases();
  const cleanName = getConsolidatedProductName(data.name.trim());
  const normName = normalizeArabicString(cleanName);
  
  // Find all previous active purchases of same item in the same branch to auto-deplete them
  // We check if normalized names match, same branch, it is active, and date of new purchase is >= active item's date via safe timestamp logic
  const activePrevs = allPurchases.filter((p) => {
    const isSameName = normalizeArabicString(p.name) === normName;
    const isSameBranch = p.branch === data.branch;
    const isActive = p.status === 'active';
    
    const dPrev = new Date(p.date).getTime() || 0;
    const dNew = new Date(data.date).getTime() || 0;
    const isNewerOrEqual = dNew >= dPrev;

    return isSameName && isSameBranch && isActive && isNewerOrEqual;
  });
  
  for (const prev of activePrevs) {
    prev.status = 'depleted';
    prev.depletedDate = data.date;
  }
  if (activePrevs.length > 0) {
    await Promise.all(activePrevs.map(prev => savePurchase(prev)));
  }
  
  const newPurchase: Purchase = {
    ...data,
    id: `pur-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    name: cleanName
  };
  await savePurchase(newPurchase);
  return newPurchase;
}

function parseQtyVal(q: string | number | undefined): number {
  if (q === undefined || q === null) return 1;
  if (typeof q === "number") return q;
  const match = String(q).replace(/,/g, "").match(/[+-]?([0-9]*[.])?[0-9]+/);
  if (match) {
    return parseFloat(match[0]) || 1;
  }
  return 1;
}

async function autoRegisterDayInputsAsPurchases(entry: DailyEntry) {
  try {
    // 1. Delete previous records for this day so we can do a clean sync / refresh on edits
    await deletePurchasesForDay(entry.id);

    // 2. Fetch current purchase records for auto depletion checks
    const allPurchases = await getPurchases();

    const purchasesToSaveMap = new Map<string, Purchase>();

    const addOrUpdate = (itemKey: string, itemName: string, priceVal: number, customQty?: string) => {
      if (priceVal <= 0) return;
      const cleanName = getConsolidatedProductName(itemName.trim());
      const normName = normalizeArabicString(cleanName);
      
      // Auto-depletion logic: Find previous active purchases of the same item in the same branch to auto-deplete them
      // Don't deplete items marked for the current day being registered (they start with `pur-${entry.id}-`)
      const activePrevs = allPurchases.filter((p) => {
        const isSameName = normalizeArabicString(p.name) === normName;
        const isSameBranch = p.branch === entry.branch;
        const isActive = p.status === 'active';
        const isNotCurrentDay = !p.id.startsWith(`pur-${entry.id}-`);
        
        const dPrev = new Date(p.date).getTime() || 0;
        const dNew = new Date(entry.date).getTime() || 0;
        const isNewerOrEqual = dNew >= dPrev;

        return isSameName && isSameBranch && isActive && isNotCurrentDay && isNewerOrEqual;
      });
        
      for (const prev of activePrevs) {
        prev.status = 'depleted';
        prev.depletedDate = entry.date;
        purchasesToSaveMap.set(prev.id, prev);
      }

      const p: Purchase = {
        id: `pur-${entry.id}-${itemKey}`,
        name: cleanName,
        date: entry.date,
        qty: customQty || "1",
        type: 'direct',
        price: priceVal,
        branch: entry.branch,
        status: 'active',
        source: 'manual',
        invoiceId: entry.id
      };
      purchasesToSaveMap.set(p.id, p);
      allPurchases.push(p);
    };

    // Standard cash box expenses (المصروفات النقدية وقسم المصروفات)
    const gasVal = Math.max(entry.pur_gas || 0, entry.gas || 0);
    if (gasVal > 0) {
      addOrUpdate("gas", "غاز", gasVal, "1");
    }

    const breadVal = Math.max(entry.pur_bread || 0, entry.bread || 0);
    if (breadVal > 0) {
      addOrUpdate("bread", "خبز", breadVal, "1");
    }

    const vegVal = Math.max(entry.pur_veg || 0, entry.vegetables || 0);
    if (vegVal > 0) {
      addOrUpdate("veg", "خضار", vegVal, "1");
    }

    const grocVal = Math.max(entry.pur_groc || 0, entry.grocery || 0);
    if (grocVal > 0) {
      addOrUpdate("groc", "بقالة", grocVal, "1");
    }

    // Warehouse purchase
    if (entry.makhzan && entry.makhzan > 0) {
      addOrUpdate("makhzan", "مستودع (حبة الأخضر)", entry.makhzan, "1");
    }

    // Invoices / payments entered as part of day
    if (entry.pepsi_paid && entry.pepsi_paid > 0 && entry.pepsi_type === 'invoice') {
      addOrUpdate("pepsi", "بيبسي", entry.pepsi_paid, "1");
    }
    if (entry.plastic_paid && entry.plastic_paid > 0 && entry.plastic_type === 'invoice') {
      addOrUpdate("plastic", "بلاستيك", entry.plastic_paid, "1");
    }
    if (entry.sauces_paid && entry.sauces_paid > 0 && entry.sauces_type === 'invoice') {
      addOrUpdate("sauces", "صلصات", entry.sauces_paid, "1");
    }
    // Only register Diesel if it is a new Invoice, completely ignoring fragmented payments/installments
    if (entry.diesel_paid && entry.diesel_paid > 0 && entry.diesel_type === 'invoice') {
      addOrUpdate("diesel", "ديزل", entry.diesel_paid, "1");
    }

    // Handlers for pur_extras (المصروفات الإضافية بالطوارئ وغيرها)
    if (entry.pur_extras && entry.pur_extras.length > 0) {
      for (let i = 0; i < entry.pur_extras.length; i++) {
        const extra = entry.pur_extras[i];
        if (extra.name && extra.amt > 0) {
          addOrUpdate(`extra-${i}`, extra.name, extra.amt, "1");
        }
      }
    }

    // Handlers for others (المصروفات الأخرى)
    if (entry.others && entry.others.length > 0) {
      for (let i = 0; i < entry.others.length; i++) {
        const oInput = entry.others[i];
        if (oInput.name && oInput.amt > 0) {
          addOrUpdate(`other-${i}`, oInput.name, oInput.amt, "1");
        }
      }
    }

    if (purchasesToSaveMap.size > 0) {
      console.log(`[Firestore Optimization] Concurrently saving ${purchasesToSaveMap.size} purchases for DailyEntry ${entry.id}`);
      await Promise.all(Array.from(purchasesToSaveMap.values()).map(p => savePurchase(p)));
    }

  } catch (err) {
    console.error("Error auto-registering day inputs as purchases:", err);
  }
}

async function autoRegisterInvoiceItemsAsPurchases(invoice: TaxInvoice, externalPurchases?: Purchase[]) {
  if (!invoice.items || invoice.items.length === 0) return;
  const allPurchases = externalPurchases || (await getPurchases());
  
  const purchasesToSave: Purchase[] = [];

  for (const item of invoice.items) {
    if (!item || !item.name || item.name.trim() === "") continue;
    const cleanName = getConsolidatedProductName(item.name.trim());
    const normName = normalizeArabicString(cleanName);
    
    // Find all previous active purchases of same item in the same branch to auto-deplete them
    // Exclude items in the SAME invoice! And date must be >= via safe timestamp comparison
    const activePrevs = allPurchases.filter((p) => {
      const isSameName = normalizeArabicString(p.name) === normName;
      const isSameBranch = p.branch === invoice.branch;
      const isActive = p.status === 'active';
      const isDifferentInvoice = p.invoiceId !== invoice.id;

      const dPrev = new Date(p.date).getTime() || 0;
      const dNew = new Date(invoice.date).getTime() || 0;
      const isNewerOrEqual = dNew >= dPrev;

      return isSameName && isSameBranch && isActive && isDifferentInvoice && isNewerOrEqual;
    });
      
    for (const prev of activePrevs) {
      prev.status = 'depleted';
      prev.depletedDate = invoice.date;
      purchasesToSave.push(prev);
    }
    
    const numericQty = parseQtyVal(item.qty);
    const unitPrice = numericQty > 0 ? Number((item.price_with_tax / numericQty).toFixed(2)) : item.price_with_tax;

    const newPurchase: Purchase = {
      id: `pur-${Date.now()}-${Math.floor(Math.random() * 1000)}-${Math.floor(Math.random() * 100)}`,
      name: cleanName,
      date: invoice.date,
      qty: item.qty ? String(item.qty) : "1",
      type: 'direct',
      price: unitPrice || item.price_with_tax || invoice.amount,
      branch: invoice.branch,
      status: 'active',
      source: 'invoice',
      invoiceId: invoice.id,
      category: item.category
    };
    purchasesToSave.push(newPurchase);
    allPurchases.push(newPurchase); // instantly accessible within the sequential in-memory flow
  }

  // Save all modified and new purchases concurrently to minimize Firestore I/O delays
  if (purchasesToSave.length > 0) {
    await Promise.all(purchasesToSave.map(p => savePurchase(p)));
  }
}



function addDaysToDate(dateStr: string, days: number): string {
  if (!dateStr || days <= 0) return dateStr;
  try {
    const parts = dateStr.split("-");
    const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    d.setDate(d.getDate() + days);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  } catch (e) {
    return dateStr;
  }
}

// Recalculate ledger function to maintain sequential carry-overs with FIFO invoice queuing
async function recalculateCarryOvers(branch: "القادسية" | "المروج"): Promise<void> {
  const settings = await getSettings();
  const allDays = await getDays();

  // Filter entries for this branch and sort ascending by date
  const filtered = allDays.filter((d) => d.branch === branch);
  filtered.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));

  // Load all installment invoices
  const allInvoices = await getInstallmentInvoices();
  // Filter for this branch
  let branchInvoices = allInvoices.filter(inv => inv.branch === branch);

  const CATEGORIES = [
    {
      key: "pepsi" as const,
      name: "بيبسي ومشروبات",
      paidKey: "pepsi_paid" as const,
      typeKey: "pepsi_type" as const,
      prevKey: "pepsi_carry_prev" as const,
      deductKey: "pepsi_deduct" as const,
      nextKey: "pepsi_carry_next" as const,
      capKey: "pepsi_cap" as const,
      getCap: (s: Settings, b: "القادسية" | "المروج") =>
        b === "القادسية" ? (s.سقف_بيبسي_قادسية || s.سقف_بيبسي || 400) : (s.سقف_بيبسي_مروج || s.سقف_بيبسي || 400)
    },
    {
      key: "plastic" as const,
      name: "صقر للتغليف",
      paidKey: "plastic_paid" as const,
      typeKey: "plastic_type" as const,
      prevKey: "plastic_carry_prev" as const,
      deductKey: "plastic_deduct" as const,
      nextKey: "plastic_carry_next" as const,
      capKey: "plastic_cap" as const,
      getCap: (s: Settings, b: "القادسية" | "المروج") =>
        b === "القادسية" ? (s.سقف_بلاستيك_قادسية || s.سقف_بلاستيك || 100) : (s.سقف_بلاستيك_مروج || s.سقف_بلاستيك || 100)
    },
    {
      key: "sauces" as const,
      name: "الصلصات والمواد الأولية",
      paidKey: "sauces_paid" as const,
      typeKey: "sauces_type" as const,
      prevKey: "sauces_carry_prev" as const,
      deductKey: "sauces_deduct" as const,
      nextKey: "sauces_carry_next" as const,
      capKey: "sauces_cap" as const,
      getCap: (s: Settings, b: "القادسية" | "المروج") =>
        b === "القادسية" ? (s.سقف_صلصات_قادسية || s.سقف_صلصات || 150) : (s.سقف_صلصات_مروج || s.سقف_صلصات || 150)
    },
    {
      key: "diesel" as const,
      name: "الديزل",
      paidKey: "diesel_paid" as const,
      typeKey: "diesel_type" as const,
      prevKey: "diesel_carry_prev" as const,
      deductKey: "diesel_deduct" as const,
      nextKey: "diesel_carry_next" as const,
      capKey: "diesel_cap" as const,
      getCap: (s: Settings, b: "القادسية" | "المروج") =>
        b === "القادسية" ? (s.سقف_ديزل_قادسية || 50) : (s.سقف_ديزل_مروج || 30)
    },
  ];

  // 1. Sync invoices from daily entries for all categories
  for (const cat of CATEGORIES) {
    for (const d of filtered) {
      const paidVal = Number(d[cat.paidKey]) || 0;
      const entryType = d[cat.typeKey];
      const autoId = `inv-${cat.key}-${branch}-${d.date}`;

      if (paidVal > 0 && entryType === "invoice") {
        const existing = branchInvoices.find(i => i.id === autoId || (i.date === d.date && i.category === cat.key));
        if (existing) {
          if (existing.originalAmount !== paidVal) {
            existing.originalAmount = paidVal;
          }
          if (d.entered_by && (!existing.enteredBy || existing.enteredBy === "محاسب ثان")) {
            existing.enteredBy = d.entered_by;
          }
        } else {
          branchInvoices.push({
            id: autoId,
            category: cat.key,
            branch,
            date: d.date,
            enteredAt: (d as any).createdAt || `${d.date}T12:00:00.000Z`,
            enteredBy: d.entered_by || "محاسب ثان",
            originalAmount: paidVal,
            paidAmount: 0,
            remainingAmount: paidVal,
            status: "queued",
            notes: d.notes || ""
          });
        }
      } else if (paidVal === 0 || entryType !== "invoice") {
        // If it was previously auto-created for this day, but now removed or switched to payment, remove it
        branchInvoices = branchInvoices.filter(i => i.id !== autoId);
      }
    }
  }

  // Pre-calculate busy days and caps for each day entry
  const cmpDays = settings.ايام_مقارنة || 7;
  const dayRatios: number[] = [];

  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    let is_busy = false;
    const prevDays = filtered.slice(Math.max(0, i - cmpDays), i);
    if (prevDays.length > 0) {
      const avg = prevDays.reduce((sum, d) => sum + (d.total_sales || 0), 0) / prevDays.length;
      if (entry.total_sales > avg * 1.25) {
        is_busy = true;
      }
    }
    const ratio = is_busy ? (1 + (settings.زيادة_عالي || 25) / 100) : 1;
    dayRatios[i] = ratio;

    entry.pepsi_cap = CATEGORIES[0].getCap(settings, branch);
    entry.plastic_cap = CATEGORIES[1].getCap(settings, branch);
    entry.sauces_cap = CATEGORIES[2].getCap(settings, branch);
    entry.diesel_cap = CATEGORIES[3].getCap(settings, branch);
  }

  // 2. Run sequential FIFO queue simulation for each category
  const updatedInvoicesToSave: InstallmentInvoice[] = [];

  for (const cat of CATEGORIES) {
    let catInvoices = branchInvoices.filter(i => i.category === cat.key);
    // Sort chronologically by date ascending, then enteredAt ascending
    catInvoices.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.enteredAt || "").localeCompare(String(b.enteredAt || "")));

    // Reset simulation state for all invoices in this category
    for (const inv of catInvoices) {
      inv.paidAmount = 0;
      inv.remainingAmount = inv.originalAmount;
      inv.status = "queued";
      inv.completedDate = null;
      inv.estimatedCompletionDate = null;
      inv.actualStartDate = null;
      inv.wasDelayed = false;
      inv.delayReason = "";
    }

    for (let i = 0; i < filtered.length; i++) {
      const entry = filtered[i];
      const ratio = dayRatios[i];
      const baseCap = cat.getCap(settings, branch);
      const limit = Number((baseCap * ratio).toFixed(2));

      // Invoices that entered on or before today
      const availableInvs = catInvoices.filter(inv => inv.date <= entry.date);

      // Carryover before today's deduction
      const prevCarry = availableInvs.reduce((sum, inv) => sum + inv.remainingAmount, 0);
      (entry as any)[cat.prevKey] = Number(prevCarry.toFixed(2));

      // Find the currently active invoice: the first available invoice with remainingAmount > 0
      const activeInv = availableInvs.find(inv => inv.remainingAmount > 0);

      // Today's deduction requested
      const paidVal = Number(entry[cat.paidKey]) || 0;
      const entryType = entry[cat.typeKey];

      let requestedDeduct = limit;
      if (entryType === "payment" && paidVal > 0) {
        requestedDeduct = paidVal;
      }

      if (activeInv) {
        activeInv.status = "active";
        // USER RULE: Deduct ONLY from activeInv! Queued new invoices are NOT touched until activeInv finishes!
        const deductAmt = Number(Math.min(requestedDeduct, activeInv.remainingAmount).toFixed(2));
        if (deductAmt > 0 && !activeInv.actualStartDate) {
          activeInv.actualStartDate = entry.date;
        }

        activeInv.remainingAmount = Number((activeInv.remainingAmount - deductAmt).toFixed(2));
        activeInv.paidAmount = Number((activeInv.paidAmount + deductAmt).toFixed(2));

        if (activeInv.remainingAmount === 0) {
          activeInv.status = "completed";
          activeInv.completedDate = entry.date;
        }

        (entry as any)[cat.deductKey] = deductAmt;
      } else {
        (entry as any)[cat.deductKey] = 0;
      }

      // Carryover remaining after today's deduction
      const nextCarry = availableInvs.reduce((sum, inv) => sum + inv.remainingAmount, 0);
      (entry as any)[cat.nextKey] = Number(nextCarry.toFixed(2));
    }

    // After all days processed, calculate estimatedCompletionDate and final statuses
    const latestEntry = filtered[filtered.length - 1];
    const latestDate = latestEntry ? latestEntry.date : new Date().toISOString().split("T")[0];
    const latestCap = cat.getCap(settings, branch);

    const openInvoices = catInvoices.filter(inv => inv.remainingAmount > 0);
    if (openInvoices.length > 0) {
      openInvoices[0].status = "active";
      const activeDays = Math.max(1, Math.ceil(openInvoices[0].remainingAmount / latestCap));
      openInvoices[0].estimatedCompletionDate = addDaysToDate(latestDate, activeDays);

      let waitDays = activeDays;
      for (let q = 1; q < openInvoices.length; q++) {
        openInvoices[q].status = "queued";
        const thisDays = Math.max(1, Math.ceil(openInvoices[q].remainingAmount / latestCap));
        openInvoices[q].estimatedCompletionDate = addDaysToDate(latestDate, waitDays + thisDays);
        waitDays += thisDays;
      }
    }

    for (const inv of catInvoices) {
      if (inv.remainingAmount === 0) {
        inv.status = "completed";
      }

      // Check whether the start was delayed due to an earlier invoice
      if (inv.actualStartDate) {
        if (inv.actualStartDate > inv.date) {
          inv.wasDelayed = true;
          inv.delayReason = `نعم، تأخر البدء حتى ${inv.actualStartDate} لوجود فاتورة سابقة قيد السداد`;
        } else {
          inv.wasDelayed = false;
          inv.delayReason = `لا، بدأ السداد فوراً بتاريخ الفاتورة (${inv.date})`;
        }
      } else if (inv.status === "queued") {
        inv.wasDelayed = true;
        inv.delayReason = `نعم، في قائمة الانتظار حالياً حتى اكتمال سداد الفاتورة السابقة`;
      } else if (inv.status === "active") {
        // Active invoice whose deduction has not started yet in the recorded days
        const priorCompleted = catInvoices.find(other => other.id !== inv.id && (other.status === "completed" || other.completedDate) && (other.completedDate || "") >= inv.date);
        if (priorCompleted) {
          inv.wasDelayed = true;
          const nextStart = priorCompleted.completedDate ? addDaysToDate(priorCompleted.completedDate, 1) : inv.date;
          inv.actualStartDate = nextStart;
          inv.delayReason = `نعم، دخلت أثناء سداد فاتورة ${priorCompleted.date}، وبدء سدادها الفعلي بتاريخ ${nextStart}`;
        } else {
          inv.wasDelayed = false;
          inv.actualStartDate = inv.date;
          inv.delayReason = `لا، بدأ السداد فوراً بتاريخ الفاتورة (${inv.date})`;
        }
      } else if (inv.status === "completed") {
        inv.wasDelayed = inv.completedDate && inv.completedDate > inv.date ? (inv.wasDelayed || false) : false;
        inv.delayReason = inv.wasDelayed ? (inv.delayReason || "نعم، تأخر البدء لوجود فاتورة سابقة") : "لا، بدأ السداد فوراً ومسددة";
      }

      updatedInvoicesToSave.push(inv);
    }
  }

  // 3. Re-verify financial sums (sales, expenses, net) for each day
  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    const madaFee = (settings.رسوم_مدى || 0.8) / 100;
    const visaFee = (settings.رسوم_فيزا || 1.5) / 100;

    const mada_total = (entry.mada1 || 0) + (entry.mada2 || 0) + (entry.mada3 || 0);
    const visa_total = (entry.visa1 || 0) + (entry.visa2 || 0) + (entry.visa3 || 0);

    entry.pos_net = Number((mada_total * (1 - madaFee) + visa_total * (1 - visaFee)).toFixed(2));
    const currentSarf = (entry.sarf !== undefined && entry.sarf !== null) ? entry.sarf : 350;
    entry.cash_net = Number(((entry.cash_box || 0) - currentSarf + (entry.cash_purchases || 0)).toFixed(2));
    entry.total_sales = Number((entry.cash_net + entry.pos_net).toFixed(2));

    const othersSum = (entry.others || []).reduce((s: number, o: any) => s + (o.amt || 0), 0);
    const purExtrasSum = (entry.pur_extras || []).reduce((s: number, e: any) => s + (e.amt || 0), 0);

    const correctExpensesTotal = (
      (entry.makhzan || 0) +
      (entry.pepsi_deduct || 0) +
      (entry.plastic_deduct || 0) +
      (entry.sauces_deduct || 0) +
      Math.max(entry.gas || 0, entry.pur_gas || 0) +
      Math.max(entry.vegetables || 0, entry.pur_veg || 0) +
      Math.max(entry.bread || 0, entry.pur_bread || 0) +
      Math.max(entry.grocery || 0, entry.pur_groc || 0) +
      (entry.diesel_deduct || 0) +
      othersSum +
      purExtrasSum +
      (entry.fixed_deduct || 0)
    );

    entry.net_day = Number((entry.total_sales - correctExpensesTotal).toFixed(2));
  }

  // Concurrently save days and installment invoices
  await Promise.all([
    saveDays(filtered),
    saveInstallmentInvoices(updatedInvoicesToSave)
  ]);
}

// --- WHATSAPP SYSTEM HELPERS ---
let memoryWhatsAppConfig: any = null;
let memoryWhatsAppMessages: any[] = [];
let whatsAppMessagesLoaded = false;

async function getWhatsAppConfig(): Promise<any> {
  if (memoryWhatsAppConfig) return memoryWhatsAppConfig;
  if (hasBackupJson("whatsapp_config_backup.json")) {
    const local = readBackupJson<any>("whatsapp_config_backup.json", null);
    if (local) {
      memoryWhatsAppConfig = local;
      return memoryWhatsAppConfig;
    }
  }
  if (isFirestoreReadQuotaExceeded) {
    memoryWhatsAppConfig = { status: "disconnected" };
    writeBackupJson("whatsapp_config_backup.json", memoryWhatsAppConfig);
    return memoryWhatsAppConfig;
  }
  try {
    const docRef = doc(db, "whatsapp_settings", "global_config");
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data();
      memoryWhatsAppConfig = data;
      writeBackupJson("whatsapp_config_backup.json", data);
      return data;
    }
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Error loading WhatsApp config from Firestore, fallback to memory:", err);
  }
  memoryWhatsAppConfig = { status: "disconnected" };
  writeBackupJson("whatsapp_config_backup.json", memoryWhatsAppConfig);
  return memoryWhatsAppConfig;
}

async function saveWhatsAppConfig(config: any): Promise<void> {
  memoryWhatsAppConfig = config;
  writeBackupJson("whatsapp_config_backup.json", config);
  try {
    await setDoc(doc(db, "whatsapp_settings", "global_config"), cleanObject(config));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving WhatsApp config to Firestore, using memory content anyway:", err);
  }
}

async function getWhatsAppMessages(): Promise<any[]> {
  if (whatsAppMessagesLoaded || memoryWhatsAppMessages.length > 0) {
    return memoryWhatsAppMessages;
  }
  if (hasBackupJson("whatsapp_messages_backup.json")) {
    const local = readBackupJson<any[]>("whatsapp_messages_backup.json", []);
    memoryWhatsAppMessages = local;
    whatsAppMessagesLoaded = true;
    return memoryWhatsAppMessages;
  }
  if (isFirestoreReadQuotaExceeded) {
    whatsAppMessagesLoaded = true;
    writeBackupJson("whatsapp_messages_backup.json", []);
    return [];
  }
  try {
    const snap = await getDocs(collection(db, "whatsapp_messages"));
    const list: any[] = [];
    snap.forEach((d) => {
      const data = d.data();
      if (data) {
        if (!data.id) data.id = d.id;
        list.push(data);
      }
    });
    const sorted = list.sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime()).slice(0, 100);
    memoryWhatsAppMessages = sorted;
    whatsAppMessagesLoaded = true;
    writeBackupJson("whatsapp_messages_backup.json", sorted);
    return sorted;
  } catch (err) {
    checkFirestoreError(err);
    console.warn("Error loading WhatsApp messages from Firestore, fallback to memory:", err);
    whatsAppMessagesLoaded = true;
    writeBackupJson("whatsapp_messages_backup.json", memoryWhatsAppMessages);
    return memoryWhatsAppMessages;
  }
}

async function saveWhatsAppMessage(msg: any): Promise<void> {
  memoryWhatsAppMessages.unshift(msg);
  if (memoryWhatsAppMessages.length > 100) {
    memoryWhatsAppMessages = memoryWhatsAppMessages.slice(0, 100);
  }
  writeBackupJson("whatsapp_messages_backup.json", memoryWhatsAppMessages);
  try {
    await setDoc(doc(db, "whatsapp_messages", msg.id), cleanObject(msg));
  } catch (err) {
    checkFirestoreError(err);
    console.error("Error saving WhatsApp message to Firestore, kept in memory anyway:", err);
  }
}

async function startServer() {
  const app = express();
  const PORT = process.env.NODE_ENV === "production" ? (Number(process.env.PORT) || 3000) : 3000;

  app.use(compression());
  app.use(express.json({ limit: "15mb" }));
  app.use(express.urlencoded({ limit: "15mb", extended: true }));

  // HEALTH CHECK ENDPOINT
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // DIAGNOSTICS ENDPOINT
  app.get("/api/diagnostics", async (req, res) => {
    const results: any = {
      timestamp: new Date().toISOString(),
      configExists: false,
      databaseTests: {}
    };

    try {
      results.configExists = fs.existsSync(CONFIG_PATH);
      if (results.configExists) {
        const confObj = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
        results.projectId = confObj.projectId;
        results.firestoreDatabaseId = confObj.firestoreDatabaseId;
      }

      // Test settings read
      try {
        const snap = await getDoc(doc(db, "settings", "app_settings"));
        results.databaseTests.settingsRead = {
          success: true,
          exists: snap.exists(),
          data: snap.exists() ? snap.data() : null
        };
      } catch (err: any) {
        results.databaseTests.settingsRead = {
          success: false,
          error: err.message || String(err),
          code: err.code,
          stack: err.stack
        };
      }

      // Test days read
      try {
        const snap = await getDocs(query(collection(db, "days"), limit(1)));
        results.databaseTests.daysRead = {
          success: true,
          count: snap.size
        };
      } catch (err: any) {
        results.databaseTests.daysRead = {
          success: false,
          error: err.message || String(err),
          code: err.code,
          stack: err.stack
        };
      }

      // Test write
      try {
        const testId = "test_diagnostics_" + Date.now();
        await setDoc(doc(db, "days", testId), {
          test: true,
          createdAt: new Date().toISOString()
        });
        results.databaseTests.writeTest = {
          success: true,
          id: testId
        };
        // Clean up
        await deleteDoc(doc(db, "days", testId));
      } catch (err: any) {
        results.databaseTests.writeTest = {
          success: false,
          error: err.message || String(err),
          code: err.code,
          stack: err.stack
        };
      }

    } catch (err: any) {
      results.error = err.message || String(err);
    }

    res.json(results);
  });

  // 1. SETTINGS ENDPOINTS
  app.get("/api/settings", async (req, res) => {
    const settings = await getSettings();
    res.json(settings);
  });


  app.post("/api/settings", async (req, res) => {
    const settings = req.body as Settings;
    await saveSettings(settings);
    
    // Recalculate carryovers for both branches as caps might have changed
    await recalculateCarryOvers("القادسية");
    await recalculateCarryOvers("المروج");
    
    res.json({ success: true, settings });
  });

  // ==========================================
  // USER AUTHENTICATION & MANAGEMENT ENDPOINTS
  // ==========================================
  app.post("/api/auth/login", async (req, res) => {
    try {
      const { username, password } = req.body;
      if (!username || !password) {
        return res.status(400).json({ error: "اسم المستخدم وكلمة المرور مطلوبة" });
      }

      const users = await getUsers();
      const user = users.find(
        (u) => u.username.toLowerCase() === username.toLowerCase()
      );

      if (!user) {
        return res.status(401).json({ error: "❌ اسم المستخدم غير موجود في النظام" });
      }

      if (user.password !== password) {
        return res.status(401).json({ error: "❌ كلمة المرور أو رمز PIN غير صحيح" });
      }

      if (user.status === "موقوف") {
        return res.status(403).json({ error: "⚠️ عذراً! هذا الحساب موقوف حالياً من قبل الإدارة" });
      }

      res.json({
        success: true,
        user: {
          username: user.username,
          displayName: user.displayName,
          role: user.role,
          status: user.status,
          branch: user.branch || "الكل",
          canEnterInvoices: user.canEnterInvoices || false
        }
      });
    } catch (err: any) {
      console.error("Login endpoint error:", err);
      res.status(500).json({ error: "خطأ في خادم تسجيل الدخول" });
    }
  });

  app.get("/api/users", async (req, res) => {
    try {
      const users = await getUsers();
      res.json(users);
    } catch (err) {
      res.status(500).json({ error: "فشل استرجاع حسابات الموظفين" });
    }
  });

  app.post("/api/users", async (req, res) => {
    try {
      const user = req.body as UnifiedUser;
      if (!user || !user.username) {
        return res.status(400).json({ error: "بيانات المستخدم غير مكتملة" });
      }
      user.id = user.username.toLowerCase();
      user.username = user.id;
      if (!user.createdAt) {
        user.createdAt = new Date().toISOString();
      }
      await saveUser(user);
      res.json({ success: true, user });
    } catch (err) {
      res.status(500).json({ error: "فشل حفظ بيانات الحساب" });
    }
  });

  app.delete("/api/users/:id", async (req, res) => {
    try {
      const userId = req.params.id;
      if (userId === "admin") {
        return res.status(400).json({ error: "⚠️ لا يمكن حذف حساب المدير العام الأساسي للنظام" });
      }
      await deleteUser(userId);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "فشل حذف الحساب" });
    }
  });

  // 2. CARRY OVER ALERT ENDPOINT
  app.get("/api/carryover", async (req, res) => {
    const branch = req.query.branch as "القادسية" | "المروج";
    const dateQuery = req.query.date as string;
    if (!branch) {
      return res.status(400).json({ error: "Branch is required" });
    }

    const settings = await getSettings();
    const allDays = await getDays();
    const allInvoices = await getInstallmentInvoices();
    
    // Filter by branch
    let filtered = allDays.filter((d) => d.branch === branch);
    
    // If a reference date is supplied, only consider days strictly before that date (yesterday and older)
    if (dateQuery) {
      filtered = filtered.filter((d) => d.date < dateQuery);
    }
    
    if (filtered.length === 0) {
      return res.json([]);
    }

    // Find latest record by date to check remaining carry-overs
    filtered.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const latest = filtered[0];

    const carries: Array<{
      key: string;
      name: string;
      carry: number;
      cap: number;
      daysLeft: number;
      totalOriginal: number;
      activeOriginal: number;
      queuedAmount: number;
      queuedCount: number;
      daysPassed: number;
      startDate: string;
      endDate: string;
      settingsKey: string;
    }> = [];

    const categories = [
      {
        key: "pepsi",
        name: "بيبسي",
        nextKey: "pepsi_carry_next" as const,
        prevKey: "pepsi_carry_prev" as const,
        paidKey: "pepsi_paid" as const,
        deductKey: "pepsi_deduct" as const,
        cap: latest.pepsi_cap !== undefined && latest.pepsi_cap !== null 
          ? latest.pepsi_cap 
          : (branch === "القادسية" 
              ? (settings.سقف_بيبسي_قادسية ?? settings.سقف_بيبسي) 
              : (settings.سقف_بيبسي_مروج ?? settings.سقف_بيبسي)),
        settingsKey: branch === "القادسية" ? "سقف_بيبسي_قادسية" : "سقف_بيبسي_مروج"
      },
      {
        key: "plastic",
        name: "بلاستيكيات",
        nextKey: "plastic_carry_next" as const,
        prevKey: "plastic_carry_prev" as const,
        paidKey: "plastic_paid" as const,
        deductKey: "plastic_deduct" as const,
        cap: latest.plastic_cap !== undefined && latest.plastic_cap !== null 
          ? latest.plastic_cap 
          : (branch === "القادسية" 
              ? (settings.سقف_بلاستيك_قادسية ?? settings.سقف_بلاستيك) 
              : (settings.سقف_بلاستيك_مروج ?? settings.سقف_بلاستيك)),
        settingsKey: branch === "القادسية" ? "سقف_بلاستيك_قادسية" : "سقف_بلاستيك_مروج"
      },
      {
        key: "sauces",
        name: "الصلصات",
        nextKey: "sauces_carry_next" as const,
        prevKey: "sauces_carry_prev" as const,
        paidKey: "sauces_paid" as const,
        deductKey: "sauces_deduct" as const,
        cap: latest.sauces_cap !== undefined && latest.sauces_cap !== null 
          ? latest.sauces_cap 
          : (branch === "القادسية" 
              ? (settings.سقف_صلصات_قادسية ?? settings.سقف_صلصات) 
              : (settings.سقف_صلصات_مروج ?? settings.سقف_صلصات)),
        settingsKey: branch === "القادسية" ? "سقف_صلصات_قادسية" : "سقف_صلصات_مروج"
      },
      {
        key: "diesel",
        name: "الديزل",
        nextKey: "diesel_carry_next" as const,
        prevKey: "diesel_carry_prev" as const,
        paidKey: "diesel_paid" as const,
        deductKey: "diesel_deduct" as const,
        cap: latest.diesel_cap !== undefined && latest.diesel_cap !== null ? latest.diesel_cap : (branch === "القادسية" ? settings.سقف_ديزل_قادسية : settings.سقف_ديزل_مروج),
        settingsKey: branch === "القادسية" ? "سقف_ديزل_قادسية" : "سقف_ديزل_مروج"
      }
    ];

    categories.forEach((cat) => {
      const latestCarryNext = latest[cat.nextKey] || 0;
      if (latestCarryNext > 0) {
        // Find installment invoices for this branch and category (on or before reference date)
        const catInvs = allInvoices.filter(
          inv => inv.branch === branch && inv.category === cat.key && (dateQuery ? inv.date <= dateQuery : true)
        );
        catInvs.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.enteredAt || "").localeCompare(String(b.enteredAt || "")));

        // Open invoices with unpaid balance
        const openInvs = catInvs.filter(inv => inv.remainingAmount > 0);
        // Active invoice: the first open invoice (or one with status === 'active')
        const activeInv = openInvs.length > 0 ? openInvs[0] : catInvs.find(inv => inv.status === "active");
        // Queued invoices: invoices entered while previous invoice was still ongoing
        const queuedInvs = openInvs.length > 1 
          ? openInvs.slice(1) 
          : catInvs.filter(inv => inv.status === "queued" && inv.id !== activeInv?.id);

        // USER RULE: Only active invoice currently being deducted appears in activeOriginal / totalOriginal
        const activeOriginal = activeInv ? activeInv.originalAmount : latestCarryNext;
        const queuedAmount = queuedInvs.reduce((sum, inv) => sum + (inv.originalAmount || 0), 0);
        const queuedCount = queuedInvs.length;

        // Trace days passed and start date for active invoice run
        let startDate = activeInv?.date || latest.date;
        let daysPassed = 0;

        for (let i = 0; i < filtered.length; i++) {
          const entry = filtered[i];
          const entryDeduct = entry[cat.deductKey] || 0;
          if (entryDeduct > 0 && entry.date >= startDate) {
            daysPassed += 1;
          }
        }

        if (daysPassed === 0) {
          for (let i = 0; i < filtered.length; i++) {
            if ((filtered[i][cat.deductKey] || 0) > 0) daysPassed += 1;
            if ((filtered[i][cat.prevKey] || 0) === 0) break;
          }
        }

        const daysLeft = Math.ceil(latestCarryNext / cat.cap);
        const estEnd = new Date(latest.date);
        estEnd.setDate(estEnd.getDate() + daysLeft);
        const endDate = estEnd.toISOString().split("T")[0];

        carries.push({
          key: cat.key,
          name: cat.name,
          carry: latestCarryNext,
          cap: cat.cap,
          daysLeft,
          totalOriginal: activeOriginal, // Only active invoice currently being deducted
          activeOriginal,
          queuedAmount,
          queuedCount,
          daysPassed,
          startDate,
          endDate,
          settingsKey: cat.settingsKey
        });
      }
    });

    res.json(carries);
  });

  // 3. DAILY REPORTS / DAYS ENDPOINTS
  app.get("/api/days", async (req, res) => {
    try {
      const branch = req.query.branch as "القادسية" | "المروج";
      const from = req.query.from as string;
      const to = req.query.to as string;

      let days = await getDays();

      if (branch) {
        days = days.filter((d) => d.branch === branch);
      }
      if (from) {
        days = days.filter((d) => d.date && d.date >= from);
      }
      if (to) {
        days = days.filter((d) => d.date && d.date <= to);
      }

      days.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
      res.json(days);
    } catch (err: any) {
      console.error("Error in GET /api/days:", err);
      res.status(500).json({ error: "Failed to fetch days" });
    }
  });

  app.post("/api/days", async (req, res) => {
    const data = req.body as Partial<DailyEntry> & { branch: "القادسية" | "المروج"; date: string };
    if (!data.branch || !data.date) {
      return res.status(400).json({ error: "Branch and Date are required" });
    }

    const settings = await getSettings();
    const madaFee = settings.رسوم_مدى / 100;
    const visaFee = settings.رسوم_فيزا / 100;

    const mada_total = (data.mada1 || 0) + (data.mada2 || 0) + (data.mada3 || 0);
    const visa_total = (data.visa1 || 0) + (data.visa2 || 0) + (data.visa3 || 0);
    
    const pos_net = Number((mada_total * (1 - madaFee) + visa_total * (1 - visaFee)).toFixed(2));
    const currentSarf = (data.sarf !== undefined && data.sarf !== null) ? data.sarf : 350;
    const cash_net = Number(((data.cash_box || 0) - currentSarf + (data.cash_purchases || 0)).toFixed(2));
    const total_sales = Number((cash_net + pos_net).toFixed(2));

    const id = `${data.branch}-${data.date}`;
    const allDays = await getDays();

    // Automatic diesel purchase split helper for "القادسية" or "المروج"
    const otherBranchName = data.branch === "القادسية" ? "المروج" : "القادسية";
    if (data.diesel_type === 'invoice') {
      const incomingDieselVal = data.diesel_paid || 0;
      const existing = allDays.find((d) => d.id === id);
      const existingDieselVal = existing ? (existing.diesel_paid || 0) : 0;
      const existingType = existing ? existing.diesel_type : undefined;

      // Only perform split if the diesel_paid value has changed or if it was not an invoice previously
      if (incomingDieselVal !== existingDieselVal || existingType !== 'invoice') {
        const qRatio = (settings.نسبة_قادسية_ديزل || 70) / 100;
        const mRatio = (settings.نسبة_مروج_ديزل || 30) / 100;

        const saveBranchRatio = data.branch === "القادسية" ? qRatio : mRatio;
        const otherBranchRatio = data.branch === "القادسية" ? mRatio : qRatio;

        const saveShare = Number((incomingDieselVal * saveBranchRatio).toFixed(2));
        const otherShare = Number((incomingDieselVal * otherBranchRatio).toFixed(2));

        // Override the diesel_paid for the branch currently being saved
        data.diesel_paid = saveShare;

        // Apply corresponding share to the other branch's daily entry for that same date
        const otherId = `${otherBranchName}-${data.date}`;
        const otherIndex = allDays.findIndex((d) => d.id === otherId);

        if (otherIndex >= 0) {
          allDays[otherIndex].diesel_paid = otherShare;
          allDays[otherIndex].diesel_type = 'invoice';
        } else if (otherShare > 0) {
          const raw_entry: DailyEntry = {
            id: otherId,
            date: data.date,
            branch: otherBranchName,
            sarf: 0,
            cash_box: 0,
            cash_purchases: 0,
            mada1: 0, mada2: 0, mada3: 0,
            visa1: 0, visa2: 0, visa3: 0,
            pos_net: 0, cash_net: 0, total_sales: 0,
            makhzan: 0,
            pepsi_paid: 0, pepsi_carry_prev: 0, pepsi_deduct: 0, pepsi_carry_next: 0,
            plastic_paid: 0, plastic_carry_prev: 0, plastic_deduct: 0, plastic_carry_next: 0,
            sauces_paid: 0, sauces_carry_prev: 0, sauces_deduct: 0, sauces_carry_next: 0,
            gas: 0, vegetables: 0, bread: 0, grocery: 0,
            diesel_paid: otherShare, diesel_carry_prev: 0, diesel_deduct: 0, diesel_carry_next: 0,
            diesel_type: 'invoice',
            others: [], fixed_deduct: 0, fixed_note: "حصة الطرف الآخر من فاتورة ديزل مشتركة في اليومية",
            notes: "", net_day: 0
          };
          allDays.push(raw_entry);
        }
      }
    }

    // Create entry
    const entry: DailyEntry = {
      id,
      date: data.date,
      branch: data.branch,
      sarf: data.sarf ?? 350,
      cash_box: data.cash_box ?? 0,
      cash_purchases: data.cash_purchases ?? 0,
      pur_gas: data.pur_gas ?? 0,
      pur_bread: data.pur_bread ?? 0,
      pur_veg: data.pur_veg ?? 0,
      pur_groc: data.pur_groc ?? 0,
      pur_extras: data.pur_extras ?? [],
      mada1: data.mada1 ?? 0,
      mada2: data.mada2 ?? 0,
      mada3: data.mada3 ?? 0,
      visa1: data.visa1 ?? 0,
      visa2: data.visa2 ?? 0,
      visa3: data.visa3 ?? 0,
      pos_net,
      cash_net,
      total_sales,
      makhzan: data.makhzan ?? 0,
      pepsi_paid: data.pepsi_paid ?? 0,
      pepsi_type: data.pepsi_type,
      pepsi_carry_prev: 0,
      pepsi_deduct: 0,
      pepsi_carry_next: 0,
      plastic_paid: data.plastic_paid ?? 0,
      plastic_type: data.plastic_type,
      plastic_carry_prev: 0,
      plastic_deduct: 0,
      plastic_carry_next: 0,
      sauces_paid: data.sauces_paid ?? 0,
      sauces_type: data.sauces_type,
      sauces_carry_prev: 0,
      sauces_deduct: 0,
      sauces_carry_next: 0,
      gas: data.gas ?? 0,
      vegetables: data.vegetables ?? 0,
      bread: data.bread ?? 0,
      grocery: data.grocery ?? 0,
      diesel_paid: data.diesel_paid ?? 0,
      diesel_type: data.diesel_type,
      diesel_carry_prev: 0,
      diesel_deduct: 0,
      diesel_carry_next: 0,
      others: data.others ?? [],
      fixed_deduct: data.fixed_deduct ?? 0,
      fixed_note: data.fixed_note ?? "",
      notes: data.notes ?? "",
      delivery_count: data.delivery_count ?? 0,
      delivery_rate: data.delivery_rate !== undefined ? data.delivery_rate : (data.branch === "القادسية" ? 6 : 1),
      entered_by: data.entered_by ?? "",
      review_status: data.review_status ?? "approved",
      extra_pos_devices: data.extra_pos_devices ?? [],
      pepsi_cap: data.pepsi_cap !== undefined ? Number(data.pepsi_cap) : undefined,
      plastic_cap: data.plastic_cap !== undefined ? Number(data.plastic_cap) : undefined,
      sauces_cap: data.sauces_cap !== undefined ? Number(data.sauces_cap) : undefined,
      diesel_cap: data.diesel_cap !== undefined ? Number(data.diesel_cap) : undefined,
      net_day: 0
    };

    // Replace if exists, or append
    const index = allDays.findIndex((d) => d.id === id);
    if (index >= 0) {
      allDays[index] = entry;
    } else {
      allDays.push(entry);
    }
    await saveDays(allDays);

    // Call dynamic carry-over recalculation loop sequentially for both branches
    await recalculateCarryOvers("القادسية");
    await recalculateCarryOvers("المروج");

    // Fetch refreshed result back
    const refreshed = (await getDays()).find((d) => d.id === id);

    // Also auto-register purchase items for the other branch on that date if updated
    const otherId = `${otherBranchName}-${data.date}`;
    const refreshedOther = (await getDays()).find((d) => d.id === otherId);

    const registerPromises: Promise<any>[] = [];
    if (refreshed) {
      registerPromises.push(autoRegisterDayInputsAsPurchases(refreshed));
    }
    if (refreshedOther) {
      registerPromises.push(autoRegisterDayInputsAsPurchases(refreshedOther));
    }
    if (registerPromises.length > 0) {
      await Promise.all(registerPromises);
    }

    res.json({
      success: true,
      entry: refreshed,
      pepsiCarry: refreshed?.pepsi_carry_next || 0,
      plasticCarry: refreshed?.plastic_carry_next || 0,
      saucesCarry: refreshed?.sauces_carry_next || 0,
      dieselCarry: refreshed?.diesel_carry_next || 0
    });
  });

  app.delete("/api/days/:id", async (req, res) => {
    const rawId = req.params.id;
    const decodedId = decodeURIComponent(rawId).trim();
    const allDays = await getDays();
    
    // Find entry either by exact rawId, decodedId, or case-insensitive/space-insensitive trim
    const entry = allDays.find((d) => 
      d.id === rawId || 
      d.id === decodedId ||
      d.id.trim() === decodedId ||
      d.id.trim() === rawId.trim()
    );
    
    if (!entry) {
      // If we can't find it, let's see if we can locate it by date and branch since the id is literally branch-date
      const dashIndex = decodedId.lastIndexOf("-");
      if (dashIndex > 0) {
        const potentialBranch = decodedId.substring(0, dashIndex);
        const potentialDate = decodedId.substring(dashIndex + 1);
        const entryByDateAndBranch = allDays.find(
          (d) => d.branch === potentialBranch && d.date === potentialDate
        );
        if (entryByDateAndBranch) {
          const branch = entryByDateAndBranch.branch;
          await Promise.all([
            deleteDay(entryByDateAndBranch.id),
            deletePurchasesForDay(entryByDateAndBranch.id),
            deleteVegGrocRecord(entryByDateAndBranch.branch, entryByDateAndBranch.date)
          ]);
          await recalculateCarryOvers(branch);
          return res.json({ success: true, deletedVegGroc: true });
        }
      }
      return res.status(404).json({ error: "Entry not found" });
    }

    const branch = entry.branch;
    const entryDate = entry.date;
    await Promise.all([
      deleteDay(entry.id),
      deletePurchasesForDay(entry.id),
      deleteVegGrocRecord(branch, entryDate)
    ]);

    // Recalculate everything after removing this day so downstream elements are re-balanced perfectly Let's go!
    await recalculateCarryOvers(branch);

    res.json({ success: true });
  });

  app.post("/api/days/bulk-delete", async (req, res) => {
    const { ids, deleteAll, branch } = req.body as { ids?: string[]; deleteAll?: boolean; branch?: string };
    const allDays = await getDays();
    
    if (deleteAll) {
      const toDeleteIds = branch && branch !== "الكل"
        ? allDays.filter((d) => d.branch === branch).map(d => d.id)
        : allDays.map(d => d.id);

      await Promise.all(toDeleteIds.map(async (id) => {
        await deleteDay(id);
        await deletePurchasesForDay(id);
      }));
    } else if (ids && ids.length > 0) {
      const decodedIds = ids.map(id => decodeURIComponent(id).trim());
      const toDelete = allDays.filter((d) => {
        const matchFound = ids.includes(d.id) || 
                           decodedIds.includes(d.id) || 
                           ids.includes(encodeURIComponent(d.id)) ||
                           ids.some(id => id.trim() === d.id.trim()) ||
                           decodedIds.some(dec => dec.trim() === d.id.trim());
        return matchFound;
      });
      await Promise.all(toDelete.map(async (d) => {
        await deleteDay(d.id);
        await deletePurchasesForDay(d.id);
      }));
    } else {
      return res.status(400).json({ error: "No ids or deleteAll specified" });
    }

    // Recalculate carryovers for both branches sequentially so everything re-balances correctly
    await recalculateCarryOvers("القادسية");
    await recalculateCarryOvers("المروج");

    res.json({ success: true });
  });

  // --- INSTALLMENT INVOICES QUEUE & HISTORY ENDPOINTS ---
  app.get("/api/installment-invoices", async (req, res) => {
    const branch = req.query.branch as "القادسية" | "المروج";
    const category = req.query.category as string;
    const limitParam = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const daysParam = parseInt(req.query.days as string, 10) || 40; // Default: last month and 10 days (40 days)
    const allParam = req.query.all === "true" || !!limitParam;

    if (!branch) {
      return res.status(400).json({ error: "Branch is required" });
    }

    // Ensure FIFO simulation and actual start/end dates are freshly computed
    try {
      await recalculateCarryOvers(branch);
    } catch (recalcErr) {
      console.warn("Could not recalculate before fetching invoices:", recalcErr);
    }

    const allInvoices = await getInstallmentInvoices();
    let branchInvoices = allInvoices.filter(inv => inv.branch === branch);
    if (category) {
      branchInvoices = branchInvoices.filter(inv => inv.category === category);
    }

    if (!allParam) {
      // Calculate cutoff date: 40 days ago
      const now = new Date();
      now.setDate(now.getDate() - daysParam);
      const cutoffDate = now.toISOString().split("T")[0];

      // Include:
      // 1. Any active or queued invoice (always visible until finished)
      // 2. Any completed invoice whose completionDate >= cutoffDate OR date >= cutoffDate
      branchInvoices = branchInvoices.filter(inv => {
        if (inv.status !== "completed") return true;
        if (inv.completedDate && inv.completedDate >= cutoffDate) return true;
        if (inv.date && inv.date >= cutoffDate) return true;
        return false;
      });
    }

    // Sort newest first
    branchInvoices.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.enteredAt || "").localeCompare(String(a.enteredAt || "")));

    if (limitParam && limitParam > 0) {
      branchInvoices = branchInvoices.slice(0, limitParam);
    }

    res.json(branchInvoices);
  });

  const getCatField = (cat: string) => {
    if (cat === "pepsi") return { paidKey: "pepsi_paid" as const, typeKey: "pepsi_type" as const };
    if (cat === "plastic") return { paidKey: "plastic_paid" as const, typeKey: "plastic_type" as const };
    if (cat === "sauces") return { paidKey: "sauces_paid" as const, typeKey: "sauces_type" as const };
    if (cat === "diesel") return { paidKey: "diesel_paid" as const, typeKey: "diesel_type" as const };
    return null;
  };

  app.post("/api/installment-invoices", async (req, res) => {
    try {
      const { category, branch, date, originalAmount, enteredBy, notes } = req.body;
      if (!category || !branch || !date || originalAmount === undefined || isNaN(Number(originalAmount))) {
        return res.status(400).json({ error: "Missing required invoice fields" });
      }

      const numAmount = Number(originalAmount);
      const allDays = await getDays();
      const dayId = `${branch}-${date}`;
      let targetDay = allDays.find(d => d.id === dayId);
      const fields = getCatField(category);

      if (targetDay) {
        if (fields) {
          (targetDay as any)[fields.paidKey] = numAmount;
          (targetDay as any)[fields.typeKey] = 'invoice';
        }
        if (!targetDay.entered_by || enteredBy === "المدير العام" || enteredBy === "مدير") {
          targetDay.entered_by = enteredBy || "المدير العام";
        }
        targetDay.review_status = "approved";
      } else {
        // Create stub daily entry so that the invoice exists in the daily timeline and history
        targetDay = {
          id: dayId,
          date,
          branch,
          sarf: 350,
          cash_box: 0,
          cash_purchases: 0,
          mada1: 0, mada2: 0, mada3: 0,
          visa1: 0, visa2: 0, visa3: 0,
          pos_net: 0, cash_net: 0, total_sales: 0,
          makhzan: 0,
          pepsi_paid: category === "pepsi" ? numAmount : 0,
          pepsi_type: category === "pepsi" ? 'invoice' : undefined,
          pepsi_carry_prev: 0, pepsi_deduct: 0, pepsi_carry_next: 0,
          plastic_paid: category === "plastic" ? numAmount : 0,
          plastic_type: category === "plastic" ? 'invoice' : undefined,
          plastic_carry_prev: 0, plastic_deduct: 0, plastic_carry_next: 0,
          sauces_paid: category === "sauces" ? numAmount : 0,
          sauces_type: category === "sauces" ? 'invoice' : undefined,
          sauces_carry_prev: 0, sauces_deduct: 0, sauces_carry_next: 0,
          gas: 0, vegetables: 0, bread: 0, grocery: 0,
          diesel_paid: category === "diesel" ? numAmount : 0,
          diesel_type: category === "diesel" ? 'invoice' : undefined,
          diesel_carry_prev: 0, diesel_deduct: 0, diesel_carry_next: 0,
          others: [],
          fixed_deduct: 0,
          fixed_note: "",
          notes: notes || "فاتورة تقسيط مدخلة من المدير العام",
          net_day: 0,
          entered_by: enteredBy || "المدير العام",
          review_status: "approved"
        };
        allDays.push(targetDay);
      }

      await saveDays(allDays);
      await autoRegisterDayInputsAsPurchases(targetDay);

      const id = `inv-${category}-${branch}-${date}-${Date.now()}`;
      const newInvoice: InstallmentInvoice = {
        id,
        category,
        branch,
        date,
        enteredAt: new Date().toISOString(),
        enteredBy: enteredBy || "المدير العام",
        originalAmount: numAmount,
        paidAmount: 0,
        remainingAmount: numAmount,
        status: "queued",
        notes: notes || ""
      };

      await saveInstallmentInvoices([newInvoice]);
      await recalculateCarryOvers(branch);

      const updated = (await getInstallmentInvoices()).find(i => i.id === id);
      res.json({ success: true, invoice: updated || newInvoice });
    } catch (err: any) {
      console.error("Error in POST /api/installment-invoices:", err);
      res.status(500).json({ error: err.message || "Failed to save installment invoice" });
    }
  });

  app.put("/api/installment-invoices/:id", async (req, res) => {
    try {
      const id = req.params.id;
      const { date, originalAmount, notes, enteredBy } = req.body;
      const allInvs = await getInstallmentInvoices();
      const target = allInvs.find(i => i.id === id);

      if (!target) {
        return res.status(404).json({ error: "الفاتورة غير موجودة" });
      }

      const oldDate = target.date;
      const newDate = date || oldDate;
      const newAmount = originalAmount !== undefined ? Number(originalAmount) : target.originalAmount;
      const fields = getCatField(target.category);

      const allDays = await getDays();

      // If date changed, clear out old day's entry field
      if (newDate !== oldDate) {
        const oldDayId = `${target.branch}-${oldDate}`;
        const oldDay = allDays.find(d => d.id === oldDayId);
        if (oldDay && fields) {
          (oldDay as any)[fields.paidKey] = 0;
          await autoRegisterDayInputsAsPurchases(oldDay);
        }
      }

      // Update or create new date's daily entry
      const newDayId = `${target.branch}-${newDate}`;
      let newDay = allDays.find(d => d.id === newDayId);
      if (newDay && fields) {
        (newDay as any)[fields.paidKey] = newAmount;
        (newDay as any)[fields.typeKey] = 'invoice';
        newDay.review_status = "approved";
        if (enteredBy) newDay.entered_by = enteredBy;
      } else if (!newDay && fields) {
        newDay = {
          id: newDayId,
          date: newDate,
          branch: target.branch,
          sarf: 350,
          cash_box: 0,
          cash_purchases: 0,
          mada1: 0, mada2: 0, mada3: 0,
          visa1: 0, visa2: 0, visa3: 0,
          pos_net: 0, cash_net: 0, total_sales: 0,
          makhzan: 0,
          pepsi_paid: target.category === "pepsi" ? newAmount : 0,
          pepsi_type: target.category === "pepsi" ? 'invoice' : undefined,
          pepsi_carry_prev: 0, pepsi_deduct: 0, pepsi_carry_next: 0,
          plastic_paid: target.category === "plastic" ? newAmount : 0,
          plastic_type: target.category === "plastic" ? 'invoice' : undefined,
          plastic_carry_prev: 0, plastic_deduct: 0, plastic_carry_next: 0,
          sauces_paid: target.category === "sauces" ? newAmount : 0,
          sauces_type: target.category === "sauces" ? 'invoice' : undefined,
          sauces_carry_prev: 0, sauces_deduct: 0, sauces_carry_next: 0,
          gas: 0, vegetables: 0, bread: 0, grocery: 0,
          diesel_paid: target.category === "diesel" ? newAmount : 0,
          diesel_type: target.category === "diesel" ? 'invoice' : undefined,
          diesel_carry_prev: 0, diesel_deduct: 0, diesel_carry_next: 0,
          others: [],
          fixed_deduct: 0,
          fixed_note: "",
          notes: notes || "تعديل فاتورة تقسيط بواسطة المدير العام",
          net_day: 0,
          entered_by: enteredBy || "المدير العام",
          review_status: "approved"
        };
        allDays.push(newDay);
      }

      await saveDays(allDays);
      if (newDay) {
        await autoRegisterDayInputsAsPurchases(newDay);
      }

      // Update invoice properties
      target.date = newDate;
      target.originalAmount = newAmount;
      if (notes !== undefined) target.notes = notes;
      if (enteredBy) target.enteredBy = enteredBy;

      await saveInstallmentInvoices([target]);
      await recalculateCarryOvers(target.branch);

      const refreshed = (await getInstallmentInvoices()).find(i => i.id === id);
      res.json({ success: true, invoice: refreshed || target });
    } catch (err: any) {
      console.error("Error in PUT /api/installment-invoices/:id:", err);
      res.status(500).json({ error: err.message || "Failed to update installment invoice" });
    }
  });

  app.delete("/api/installment-invoices/:id", async (req, res) => {
    try {
      const id = req.params.id;
      const allInvs = await getInstallmentInvoices();
      const target = allInvs.find(i => i.id === id);
      if (target) {
        const allDays = await getDays();
        const dayId = `${target.branch}-${target.date}`;
        const targetDay = allDays.find(d => d.id === dayId);
        const fields = getCatField(target.category);

        if (targetDay && fields) {
          (targetDay as any)[fields.paidKey] = 0;
          await saveDays(allDays);
          await autoRegisterDayInputsAsPurchases(targetDay);
        }

        await deleteInstallmentInvoice(id);
        await recalculateCarryOvers(target.branch);
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error in DELETE /api/installment-invoices/:id:", err);
      res.status(500).json({ error: err.message || "Failed to delete installment invoice" });
    }
  });

  // VEGETABLES & GROCERY / DETERGENTS (خضار وبقالة ومنظفات) ENDPOINTS
  app.get("/api/veg-groc", async (req, res) => {
    try {
      const branch = req.query.branch as string;
      const date = req.query.date as string;
      if (!branch || !date) {
        return res.status(400).json({ error: "الفرع والتاريخ مطلوبان" });
      }
      const record = await getVegGrocRecord(branch, date);
      if (record) {
        const numExtraVeg = Number(record.secondAccountantExtraVeg) || 0;
        const extraGrocSum = (record.secondAccountantExtraGrocItems || []).reduce((s, it) => s + (Number(it.amt) || 0), 0);
        record.secondAccountantTotalVeg = numExtraVeg;
        record.secondAccountantTotalGroc = extraGrocSum;
        record.combinedTotalVeg = Number(((record.totalVeg || 0) + numExtraVeg).toFixed(2));
        record.combinedTotalGroc = Number(((record.totalGroc || 0) + extraGrocSum).toFixed(2));
        record.combinedGrandTotal = Number((record.combinedTotalVeg + record.combinedTotalGroc).toFixed(2));
        return res.json(record);
      }

      res.json({
        id: `${branch}-${date}`,
        branch,
        date,
        items: [],
        totalVeg: 0,
        totalGroc: 0,
        status: "new",
        secondAccountantExtraVeg: 0,
        secondAccountantExtraGrocItems: [],
        secondAccountantTotalVeg: 0,
        secondAccountantTotalGroc: 0,
        combinedTotalVeg: 0,
        combinedTotalGroc: 0,
        combinedGrandTotal: 0
      });
    } catch (err: any) {
      console.error("Error in GET /api/veg-groc:", err);
      res.status(500).json({ error: "فشل استرجاع بيانات الخضار والبقالة: " + err.message });
    }
  });

  app.get("/api/veg-groc/pending", async (req, res) => {
    try {
      const branch = req.query.branch as string;
      const all = await getVegGrocRecords();
      let pending = all.filter(r => r.status === "pending" || (r.items && r.items.some(i => i.status === "pending")));
      if (branch && branch !== "الكل") {
        pending = pending.filter(r => r.branch === branch);
      }
      pending.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      res.json(pending);
    } catch (err: any) {
      console.error("Error in GET /api/veg-groc/pending:", err);
      res.status(500).json({ error: "فشل استرجاع الفواتير المعلقة: " + err.message });
    }
  });

  app.post("/api/veg-groc", async (req, res) => {
    try {
      const { branch, date, items, enteredBy, userRole } = req.body;
      if (!branch || !date) {
        return res.status(400).json({ error: "الفرع والتاريخ مطلوبان" });
      }

      const existing = await getVegGrocRecord(branch, date);
      const isManager = userRole === "مدير";

      // If approved, strictly forbid Abdullah / non-manager from modifying or deleting
      if (existing && existing.status === "approved" && !isManager) {
        return res.status(403).json({
          error: "تم اعتماد فواتير الخضار والبقالة لهذا اليوم رسمياً من المدير العام. لا يسمح للمحاسب عبدالله بالتعديل أو الحذف بعد الاعتماد."
        });
      }

      const safeItems: VegGrocItem[] = Array.isArray(items) ? items.map((it: any, idx: number) => ({
        id: it.id || `item_${Date.now()}_${idx}`,
        category: it.category === "منظفات_وبقالة" ? "منظفات_وبقالة" : "خضار",
        name: String(it.name || "").trim(),
        price: Number(it.price) || 0,
        invoiceImage: it.invoiceImage || undefined,
        enteredBy: it.enteredBy || enteredBy || "المحاسب عبدالله",
        enteredAt: it.enteredAt || new Date().toISOString(),
        status: it.status || "pending"
      })) : [];

      // Calculate totals from items
      const totalVeg = Number(safeItems
        .filter(it => it.category === "خضار")
        .reduce((sum, it) => sum + (Number(it.price) || 0), 0)
        .toFixed(2));

      const totalGroc = Number(safeItems
        .filter(it => it.category === "منظفات_وبقالة")
        .reduce((sum, it) => sum + (Number(it.price) || 0), 0)
        .toFixed(2));

      const extraVegNum = existing?.secondAccountantExtraVeg || 0;
      const extraGrocItems = existing?.secondAccountantExtraGrocItems || [];
      const extraGrocSum = extraGrocItems.reduce((s: number, it: any) => s + (Number(it.amt) || 0), 0);

      const combinedTotalVeg = Number((totalVeg + extraVegNum).toFixed(2));
      const combinedTotalGroc = Number((totalGroc + extraGrocSum).toFixed(2));

      const record: VegGrocRecord = {
        id: `${branch}-${date}`,
        branch,
        date,
        items: safeItems,
        totalVeg,
        totalGroc,
        status: isManager && existing?.status === "approved" ? "approved" : "pending", // Keep approved if manager edits, else pending
        secondAccountantExtraVeg: extraVegNum,
        secondAccountantExtraGrocItems: extraGrocItems,
        secondAccountantTotalVeg: extraVegNum,
        secondAccountantTotalGroc: extraGrocSum,
        secondAccountantEnteredBy: existing?.secondAccountantEnteredBy,
        secondAccountantEnteredAt: existing?.secondAccountantEnteredAt,
        combinedTotalVeg,
        combinedTotalGroc,
        combinedGrandTotal: Number((combinedTotalVeg + combinedTotalGroc).toFixed(2))
      };

      await saveVegGrocRecord(record);
      res.json({ success: true, record });
    } catch (err: any) {
      console.error("Error in POST /api/veg-groc:", err);
      res.status(500).json({ error: "فشل حفظ بيانات الخضار والبقالة: " + err.message });
    }
  });

  app.delete("/api/veg-groc", async (req, res) => {
    try {
      const branch = req.query.branch as string;
      const date = req.query.date as string;
      const userRole = (req.query.userRole as string) || (req.body?.userRole as string);

      if (!branch || !date) {
        return res.status(400).json({ error: "الفرع والتاريخ مطلوبان" });
      }

      const existing = await getVegGrocRecord(branch, date);
      if (!existing) {
        return res.json({ success: true, message: "لا توجد فواتير مسجلة لهذا اليوم" });
      }

      // If approved and requester is NOT manager, deny deletion
      if (existing.status === "approved" && userRole !== "مدير") {
        return res.status(403).json({
          error: "فواتير الخضار والبقالة معتمدة رسمياً من المدير العام. لا يسمح للمحاسب عبدالله بالحذف بعد الاعتماد."
        });
      }

      await deleteVegGrocRecord(branch, date);

      // Reset vegetables and grocery amounts in DailyEntry if day exists
      try {
        const allDays = await getDays();
        const targetDay = allDays.find(d => d.branch === branch && d.date === date);
        if (targetDay) {
          targetDay.pur_veg = 0;
          targetDay.pur_groc = 0;
          targetDay.vegetables = 0;
          targetDay.grocery = 0;
          const extrasSum = (targetDay.pur_extras || []).reduce((acc, it) => acc + (it.amt || 0), 0);
          targetDay.cash_purchases = Number(((targetDay.pur_gas || 0) + (targetDay.pur_bread || 0) + extrasSum).toFixed(2));
          targetDay.cash_net = Number(((targetDay.cash_box || 0) - (targetDay.sarf ?? 350) + targetDay.cash_purchases).toFixed(2));
          targetDay.total_sales = Number((targetDay.cash_net + (targetDay.pos_net || 0)).toFixed(2));
          await saveDays(allDays);
        }
      } catch (daySyncErr) {
        console.warn("Could not reset day pur_veg/pur_groc:", daySyncErr);
      }

      res.json({ success: true, message: "تم حذف وتفريغ فواتير الخضار والبقالة لهذا اليوم بنجاح" });
    } catch (err: any) {
      console.error("Error in DELETE /api/veg-groc:", err);
      res.status(500).json({ error: "فشل حذف فواتير الخضار والبقالة: " + err.message });
    }
  });

  // Manager Approval endpoint
  // Combines inputs from Abdullah and Second Accountant, wipes images to save memory, and syncs to Day Entry
  app.post("/api/veg-groc/approve", async (req, res) => {
    try {
      const { branch, date, approvedBy } = req.body;
      if (!branch || !date) {
        return res.status(400).json({ error: "الفرع والتاريخ مطلوبان" });
      }

      const record = await getVegGrocRecord(branch, date);
      if (!record) {
        return res.status(404).json({ error: "لم يتم العثور على سجل الخضار والبقالة لهذا اليوم" });
      }

      // 1. Mark as approved
      record.status = "approved";
      record.approvedAt = new Date().toISOString();
      record.approvedBy = approvedBy || "المدير العام";

      // 2. Erase all invoice images to keep site lightning-fast and save storage
      let deletedImagesCount = 0;
      if (Array.isArray(record.items)) {
        record.items.forEach(it => {
          it.status = "approved";
          if (it.invoiceImage) {
            deletedImagesCount++;
            delete it.invoiceImage;
          }
        });
      }

      // 3. Compute combined totals: Abdullah + Second Accountant
      const numExtraVeg = Number(record.secondAccountantExtraVeg) || 0;
      const extraGrocSum = (record.secondAccountantExtraGrocItems || []).reduce((s, it) => s + (Number(it.amt) || 0), 0);
      record.secondAccountantTotalVeg = numExtraVeg;
      record.secondAccountantTotalGroc = extraGrocSum;

      record.combinedTotalVeg = Number(((record.totalVeg || 0) + numExtraVeg).toFixed(2));
      record.combinedTotalGroc = Number(((record.totalGroc || 0) + extraGrocSum).toFixed(2));
      record.combinedGrandTotal = Number((record.combinedTotalVeg + record.combinedTotalGroc).toFixed(2));

      await saveVegGrocRecord(record);

      // 4. Update the DailyEntry if it exists for this branch & date
      try {
        const allDays = await getDays();
        const targetDay = allDays.find(d => d.branch === branch && d.date === date);
        if (targetDay) {
          targetDay.pur_veg = record.combinedTotalVeg;
          targetDay.pur_groc = record.combinedTotalGroc;
          targetDay.vegetables = record.combinedTotalVeg;
          targetDay.grocery = record.combinedTotalGroc;

          // Recompute cash purchases
          const extrasSum = (targetDay.pur_extras || []).reduce((acc, it) => acc + (it.amt || 0), 0);
          targetDay.cash_purchases = Number(((targetDay.pur_gas || 0) + (targetDay.pur_bread || 0) + targetDay.pur_veg + targetDay.pur_groc + extrasSum).toFixed(2));
          targetDay.cash_net = Number(((targetDay.cash_box || 0) - (targetDay.sarf ?? 350) + targetDay.cash_purchases).toFixed(2));
          targetDay.total_sales = Number((targetDay.cash_net + (targetDay.pos_net || 0)).toFixed(2));

          await saveDays(allDays);
          await autoRegisterDayInputsAsPurchases(targetDay);
        }
      } catch (daySyncErr) {
        console.warn("Could not sync approved veg/groc directly to day record:", daySyncErr);
      }

      res.json({
        success: true,
        record,
        message: `تم اعتماد فواتير الخضار والبقالة بنجاح، بجمع مدخلات المحاسب عبدالله والمحاسب الثاني (خضار: ${record.combinedTotalVeg} ر.س، بقالة: ${record.combinedTotalGroc} ر.س)، وتفريغ ${deletedImagesCount} صورة لتخفيف العبء على الموقع.`
      });
    } catch (err: any) {
      console.error("Error in POST /api/veg-groc/approve:", err);
      res.status(500).json({ error: "فشل اعتماد فواتير الخضار والبقالة: " + err.message });
    }
  });

  // Second Accountant additions endpoint
  // Allows Second Accountant to enter total amounts for vegetables and multiple grocery items
  app.post("/api/veg-groc/second-accountant", async (req, res) => {
    try {
      const { branch, date, extraVeg, extraGrocItems, enteredBy } = req.body;
      if (!branch || !date) {
        return res.status(400).json({ error: "الفرع والتاريخ مطلوبان" });
      }

      let record = await getVegGrocRecord(branch, date);
      const isNewRecord = !record;
      if (!record) {
        record = {
          id: `${branch}-${date}`,
          branch,
          date,
          items: [],
          totalVeg: 0,
          totalGroc: 0,
          status: "pending" // Pending manager review if entered first
        };
      }

      const numExtraVeg = Number(extraVeg) || 0;
      const safeGrocItems: SecondAccountantGrocItem[] = Array.isArray(extraGrocItems)
        ? extraGrocItems.map((it: any, idx: number) => ({
            id: it.id || `groc_${Date.now()}_${idx}`,
            amt: Number(it.amt) || 0
          }))
        : [];

      const sumExtraGroc = safeGrocItems.reduce((acc, it) => acc + (Number(it.amt) || 0), 0);

      record.secondAccountantExtraVeg = numExtraVeg;
      record.secondAccountantExtraGrocItems = safeGrocItems;
      record.secondAccountantTotalVeg = numExtraVeg;
      record.secondAccountantTotalGroc = sumExtraGroc;
      record.secondAccountantEnteredBy = enteredBy || "المحاسب الثاني";
      record.secondAccountantEnteredAt = new Date().toISOString();

      record.combinedTotalVeg = Number(((record.totalVeg || 0) + numExtraVeg).toFixed(2));
      record.combinedTotalGroc = Number(((record.totalGroc || 0) + sumExtraGroc).toFixed(2));
      record.combinedGrandTotal = Number((record.combinedTotalVeg + record.combinedTotalGroc).toFixed(2));

      // If the base was already approved by manager, keep approved status and update DayEntry
      if (record.status === "approved") {
        try {
          const allDays = await getDays();
          const targetDay = allDays.find(d => d.branch === branch && d.date === date);
          if (targetDay) {
            targetDay.pur_veg = record.combinedTotalVeg;
            targetDay.pur_groc = record.combinedTotalGroc;
            targetDay.vegetables = record.combinedTotalVeg;
            targetDay.grocery = record.combinedTotalGroc;
            const extrasSum = (targetDay.pur_extras || []).reduce((acc, it) => acc + (it.amt || 0), 0);
            targetDay.cash_purchases = Number(((targetDay.pur_gas || 0) + (targetDay.pur_bread || 0) + targetDay.pur_veg + targetDay.pur_groc + extrasSum).toFixed(2));
            targetDay.cash_net = Number(((targetDay.cash_box || 0) - (targetDay.sarf ?? 350) + targetDay.cash_purchases).toFixed(2));
            targetDay.total_sales = Number((targetDay.cash_net + (targetDay.pos_net || 0)).toFixed(2));
            await saveDays(allDays);
            await autoRegisterDayInputsAsPurchases(targetDay);
          }
        } catch (daySyncErr) {
          console.warn("Could not sync second accountant extras directly to day record:", daySyncErr);
        }
      } else {
        // If not yet approved, mark as pending manager approval
        record.status = "pending";
      }

      await saveVegGrocRecord(record);
      res.json({ success: true, record });
    } catch (err: any) {
      console.error("Error in POST /api/veg-groc/second-accountant:", err);
      res.status(500).json({ error: "فشل حفظ مبالغ المحاسب الثاني الإضافية: " + err.message });
    }
  });

  // 4. SHARED DIESEL BILLS ENDPOINTS
  app.get("/api/diesel", async (req, res) => {
    const from = req.query.from as string;
    const to = req.query.to as string;
    let bills = await getDiesels();

    if (from) bills = bills.filter((b) => b.date >= from);
    if (to) bills = bills.filter((b) => b.date <= to);

    bills.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    res.json(bills);
  });

  app.post("/api/diesel", async (req, res) => {
    const data = req.body as { date: string; total: number; notes: string };
    if (!data.date || !data.total) {
      return res.status(400).json({ error: "Date and Total are required" });
    }

    const settings = await getSettings();
    const qRatio = (settings.نسبة_قادسية_ديزل || 70) / 100;
    const mRatio = (settings.نسبة_مروج_ديزل || 30) / 100;

    const q_share = Number((data.total * qRatio).toFixed(2));
    const m_share = Number((data.total * mRatio).toFixed(2));

    const bill: SharedDiesel = {
      id: `diesel-${data.date}-${Date.now()}`,
      date: data.date,
      total: data.total,
      notes: data.notes || "",
      q_share,
      m_share
    };

    const bills = await getDiesels();
    bills.push(bill);
    await saveDiesels(bills);

    // Insert diesel expenditures into each branch's daily entry for that date dynamically!
    const allDays = await getDays();
    
    const applyDieselToBranch = (branch: "القادسية" | "المروج", share: number) => {
      const dayId = `${branch}-${data.date}`;
      const index = allDays.findIndex((d) => d.id === dayId);
      
      if (index >= 0) {
        allDays[index].diesel_paid = (allDays[index].diesel_paid || 0) + share;
      } else {
        // Create an empty entry on that date to record this diesel
        const raw_entry: DailyEntry = {
          id: dayId,
          date: data.date,
          branch,
          sarf: 0,
          cash_box: 0,
          cash_purchases: 0,
          mada1: 0, mada2: 0, mada3: 0,
          visa1: 0, visa2: 0, visa3: 0,
          pos_net: 0, cash_net: 0, total_sales: 0,
          makhzan: 0,
          pepsi_paid: 0, pepsi_carry_prev: 0, pepsi_deduct: 0, pepsi_carry_next: 0,
          plastic_paid: 0, plastic_carry_prev: 0, plastic_deduct: 0, plastic_carry_next: 0,
          sauces_paid: 0, sauces_carry_prev: 0, sauces_deduct: 0, sauces_carry_next: 0,
          gas: 0, vegetables: 0, bread: 0, grocery: 0,
          diesel_paid: share, diesel_carry_prev: 0, diesel_deduct: 0, diesel_carry_next: 0,
          diesel_type: 'invoice',
          others: [], fixed_deduct: 0, fixed_note: "فاتورة ديزل مشتركة ببرمجة النظام",
          notes: "", net_day: 0
        };
        allDays.push(raw_entry);
      }
    };

    applyDieselToBranch("القادسية", q_share);
    applyDieselToBranch("المروج", m_share);

    await saveDays(allDays);

    // Dynamic carryover sequential recalculation of both branches
    await recalculateCarryOvers("القادسية");
    await recalculateCarryOvers("المروج");

    res.json({ success: true, bill });
  });

  // 5. TAX INVOICE ENDPOINTS
  app.get("/api/tax-companies", async (req, res) => {
    try {
      const fresh = req.query.fresh === "true";
      const list = await getTaxRegisteredCompanies(fresh);
      res.json(list);
    } catch (err: any) {
      console.error("Error in /api/tax-companies:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/tax-companies", async (req, res) => {
    try {
      const { id, name } = req.body;
      if (!name) {
        return res.status(400).json({ error: "اسم المورد مطلوب" });
      }
      const companyId = id || `comp-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const company: TaxCompany = { id: companyId, name: name.trim() };
      await saveTaxRegisteredCompany(company);
      res.json({ success: true, company });
    } catch (err: any) {
      console.error("Error in POST /api/tax-companies:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/tax-companies/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteTaxRegisteredCompany(id);
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error in DELETE /api/tax-companies:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // TAX CASH ENDPOINTS
  app.get("/api/tax-cash", async (req, res) => {
    try {
      const branch = req.query.branch as string;
      const date = req.query.date as string;
      const fresh = req.query.fresh === "true";
      let list = await getTaxCashList(fresh);
      if (branch) {
        list = list.filter((item) => item.branch === branch);
      }
      if (date) {
        list = list.filter((item) => item.date === date);
      }
      res.json(list);
    } catch (err: any) {
      console.error("Error in GET /api/tax-cash:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/tax-cash", async (req, res) => {
    try {
      const { branch, date, cash } = req.body;
      if (!branch || !date) {
        return res.status(400).json({ error: "Branch and date are required" });
      }
      const numCash = typeof cash === "number" ? cash : (parseFloat(String(cash)) || 0);
      const docId = `${branch}_${date}`;
      const record: TaxCashEntry = {
        id: docId,
        branch,
        date,
        cash: numCash,
        updatedAt: new Date().toISOString()
      };
      const saved = await saveTaxCashRecord(record);
      res.json({ success: true, record: saved });
    } catch (err: any) {
      console.error("Error in POST /api/tax-cash:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/tax-cash/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteTaxCashRecord(id);
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error in DELETE /api/tax-cash:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/tax-invoices", async (req, res) => {
    try {
      const from = req.query.from as string;
      const to = req.query.to as string;
      const status = req.query.status as string;
      const includeImage = req.query.includeImage === "true";
      const fresh = req.query.fresh === "true";
      let invoices = await getTaxInvoices(fresh);

      if (from && to) {
        invoices = invoices.filter((i) => {
          const d1 = i.date;
          const d2 = i.invoice_date;
          const m1 = Boolean(d1 && d1 >= from && d1 <= to);
          const m2 = Boolean(d2 && d2 >= from && d2 <= to);
          const mFallback = Boolean((d1 || d2) && (d1 || d2) >= from && (d1 || d2) <= to);
          return m1 || m2 || mFallback;
        });
      } else if (from) {
        invoices = invoices.filter((i) => {
          const d1 = i.date;
          const d2 = i.invoice_date;
          return Boolean((d1 && d1 >= from) || (d2 && d2 >= from));
        });
      } else if (to) {
        invoices = invoices.filter((i) => {
          const d1 = i.date;
          const d2 = i.invoice_date;
          return Boolean((d1 && d1 <= to) || (d2 && d2 <= to));
        });
      }

      if (status) {
        invoices = invoices.filter((i) => {
          if (status === "approved") {
            return i.status === "approved" || !i.status;
          }
          return i.status === status;
        });
      }

      invoices.sort((a, b) => String(b.date || b.invoice_date || "").localeCompare(String(a.date || a.invoice_date || "")));

      // CRITICAL FOR PERFORMANCE & RENDER STABILITY:
      // Exclude heavy rawImage base64 payloads by default to keep response lightweight (~80KB vs ~200MB).
      // When a single invoice image is needed for inspection, GET /api/tax-invoices/:id is called.
      if (!includeImage) {
        invoices = invoices.map(inv => {
          const { rawImage, ...rest } = inv;
          return rest as TaxInvoice;
        });
      } else {
        invoices = invoices.map(inv => {
          if (inv.rawImage) return inv;
          const diskImg = readInvoiceImage(inv.id);
          return diskImg ? { ...inv, rawImage: diskImg } : inv;
        });
      }

      res.json(invoices);
    } catch (err: any) {
      console.error("Error in GET /api/tax-invoices:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/tax-invoices/:id", async (req, res) => {
    const rawId = req.params.id;
    const decodedId = decodeURIComponent(rawId).trim();
    const inv = taxInvoicesCache.get(decodedId) || taxInvoicesCache.get(rawId) || (await getTaxInvoices()).find(i => i.id === rawId || i.id === decodedId);
    if (!inv) {
      return res.status(404).json({ error: "Invoice not found" });
    }
    let rawImage = inv.rawImage || readInvoiceImage(inv.id);
    if (!rawImage && (inv as any).hasImage && !isFirestoreReadQuotaExceeded && db) {
      rawImage = await readInvoiceImageFromFirestore(inv.id);
      if (!rawImage) {
        try {
          const snap = await withTimeout(getDoc(doc(db, "tax_invoices", inv.id)), 8000);
          if (snap.exists()) {
            const full = snap.data() as any;
            if (full?.rawImage) {
              rawImage = full.rawImage;
            }
          }
        } catch {}
      }
      if (rawImage) {
        writeInvoiceImage(inv.id, rawImage);
      }
    }
    res.json({ ...inv, rawImage: rawImage || "" });
  });

  app.post("/api/tax-invoices", async (req, res) => {
    let inputs = req.body;
    if (!Array.isArray(inputs)) {
      inputs = [inputs];
    }

    const invoices = await getTaxInvoices();
    const saved: TaxInvoice[] = [];
    const allPurchases = await getPurchases(); // Fetch once unified here to maintain complete consistency in loop

    for (const data of inputs) {
      if (!data.date || !data.amount) continue;

      const invoiceItems = Array.isArray(data.items) ? data.items.map((it: any) => {
        let name = String(it.name || it.product_name || "").trim();
        let category = String(it.category || "").trim();
        if (!name && category) {
          name = category;
          category = "";
        }
        return {
          ...it,
          name,
          category
        };
      }) : [];

      const finalInvDate = (data.invoice_date && String(data.invoice_date).trim()) || data.date;
      const isApprovedByDefault = data.status === "approved" || (!data.status && data.createdBy === "admin");
      const invoiceStatus = data.status || (isApprovedByDefault ? "approved" : "pending");

      const invoice: TaxInvoice = {
        id: `tax-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        date: finalInvDate,
        branch: data.branch || "القادسية",
        company: data.company || "",
        invoice_no: data.invoice_no || "",
        invoice_date: finalInvDate,
        amount: data.amount,
        items: invoiceItems,
        createdBy: data.createdBy || "",
        status: invoiceStatus,
        rawImage: (invoiceStatus === "approved") ? "" : (data.rawImage || ""),
        fileType: (invoiceStatus === "approved") ? "" : (data.fileType || "")
      };

      invoices.push(invoice);
      saved.push(invoice);

      if (invoice.status === "approved" && invoice.items && invoice.items.length > 0) {
        await autoRegisterInvoiceItemsAsPurchases(invoice, allPurchases);
      }
    }

    await saveTaxInvoices(invoices);
    res.json({ success: true, count: saved.length, invoices: saved });
  });

  app.delete("/api/tax-invoices/:id", async (req, res) => {
    const id = req.params.id;
    await Promise.all([
      deleteTaxInvoice(id),
      deletePurchasesForInvoice(id)
    ]);
    res.json({ success: true });
  });

  app.post("/api/tax-invoices/bulk-delete", async (req, res) => {
    try {
      const { ids, all, from, to, branch } = req.body as { ids?: string[]; all?: boolean; from?: string; to?: string; branch?: string };
      
      if (all) {
        let allInvoices = await getTaxInvoices();
        if (from) allInvoices = allInvoices.filter((i) => i.date >= from);
        if (to) allInvoices = allInvoices.filter((i) => i.date <= to);
        if (branch && branch !== "الكل") allInvoices = allInvoices.filter((i) => i.branch === branch);
        
        await Promise.all(allInvoices.map(async (i) => {
          await deleteTaxInvoice(i.id);
          await deletePurchasesForInvoice(i.id);
        }));
        return res.json({ success: true, message: `تم حذف جميع الفواتير الضريبية (${allInvoices.length}) للفترة المحددة بنجاح` });
      }

      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ error: "Required array parameter 'ids' is missing or empty" });
      }

      await Promise.all(ids.map(async (id) => {
        await deleteTaxInvoice(id);
        await deletePurchasesForInvoice(id);
      }));
      res.json({ success: true, message: `تم حذف الفواتير الضريبية المحددة (${ids.length}) بنجاح` });
    } catch (err: any) {
      console.error("Error bulk deleting tax invoices:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/tax-invoices/:id", async (req, res) => {
    const id = req.params.id;
    const data = req.body;
    try {
      if (!data.date || data.amount === undefined) {
        return res.status(400).json({ error: "Required fields date and amount are missing" });
      }
      const existingInvoices = await getTaxInvoices();
      const existing = existingInvoices.find(i => i.id === id);

      // If the invoice is being approved by the manager, remove the image so it doesn't weigh down system memory and disk
      const isApprovedStatus = (data.status === "approved");
      const rawImg = isApprovedStatus ? "" : (data.rawImage !== undefined && data.rawImage !== "" ? data.rawImage : (existing?.rawImage || readInvoiceImage(id) || ""));
      const fileTp = isApprovedStatus ? "" : (data.fileType !== undefined && data.fileType !== "" ? data.fileType : (existing?.fileType || ""));

      const rawItems = Array.isArray(data.items) ? data.items : (existing?.items || []);
      const normalizedItems = rawItems.map((it: any) => {
        let name = String(it.name || it.product_name || "").trim();
        let category = String(it.category || "").trim();
        if (!name && category) {
          name = category;
          category = "";
        }
        return {
          ...it,
          name,
          category
        };
      });

      const finalDate = (data.invoice_date && String(data.invoice_date).trim()) || (data.date && String(data.date).trim()) || existing?.invoice_date || existing?.date || "";
      const updatedInvoice: TaxInvoice = {
        id,
        date: finalDate,
        branch: data.branch || existing?.branch || "القادسية",
        company: data.company || existing?.company || "",
        invoice_no: data.invoice_no !== undefined ? data.invoice_no : (existing?.invoice_no || ""),
        invoice_date: finalDate,
        amount: parseFloat(data.amount),
        items: normalizedItems,
        createdBy: data.createdBy || existing?.createdBy || "",
        status: data.status || existing?.status || "approved",
        rawImage: rawImg,
        fileType: fileTp
      };

      // Save tax invoice and clean old purchases in parallel to maximize speed
      await Promise.all([
        saveTaxInvoices([updatedInvoice]),
        deletePurchasesForInvoice(id)
      ]);

      if (updatedInvoice.status === "approved" && updatedInvoice.items && updatedInvoice.items.length > 0) {
        await autoRegisterInvoiceItemsAsPurchases(updatedInvoice);
      }

      res.json({ success: true, invoice: updatedInvoice });
    } catch (err: any) {
      console.error("Error updating tax invoice:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // 5.5 AI INVOICE SCANNING / PARSING
  app.post("/api/parse-invoice", async (req, res) => {
    try {
      const { images } = req.body as { images?: string[] };
      if (!images || !Array.isArray(images) || images.length === 0) {
        return res.status(400).json({ error: "No images provided" });
      }

      const aiClient = getAiClient();
      if (!aiClient) {
        return res.status(500).json({ 
          error: "لم يتم ضبط متغير البيئة (GEMINI_API_KEY) في خادم الاستضافة." 
        });
      }

      // Process single image helper function
      const parseSingleImage = async (img: string, idx: number) => {
        try {
          // Extract mime type and base64 data
          const matches = img.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/s);
          let mimeType = "image/jpeg";
          let base64Data = img;

          if (matches && matches.length === 3) {
            mimeType = matches[1];
            base64Data = matches[2];
          }

          // Clean whitespace, carriage returns and line feeds from base64 data
          base64Data = base64Data.replace(/[\r\n\s]/g, "");

          // Highly precise prompt for absolute accuracy in OCR numbers and details
          const promptInstruction = "You are an expert OCR AI system specialized in Saudi Arabian tax invoices (ZATCA / هيئة الزكاة والضريبة والجمارك) and receipt analysis.\n\n" +
            "CRITICAL EXTRACTION DIRECTIVES:\n" +
            "1. NUMBERS & AMOUNTS ACCURACY:\n" +
            "   - Read every number with digit-by-digit precision. Convert all Arabic-Indic numerals (٠١٢٣٤٥٦٧٨٩) to standard English numbers (0-9).\n" +
            "   - Preserve decimal points accurately. Do NOT confuse thousands separators (,) with decimal points (.). For example: '1,250.50' is 1250.5, '15.00' is 15.0, '12.50' is 12.5 (never 1250).\n" +
            "   - Grand Total ('amount'): Locate the ultimate final payable total (الإجمالي شامل ضريبة القيمة المضافة / المجموع الكلي / Grand Total / Net Total). Extract the exact number.\n\n" +
            "2. SUPPLIER / COMPANY NAME ('company'):\n" +
            "   - Extract the Arabic trade name of the supplier/vendor clearly (e.g. المراعي, نادك, اسواق العثيم, شركة الغاز, دواجن الوطنية, الخ).\n" +
            "   - If the supplier name is completely unrecognizable or missing, output 'فاتورة'.\n\n" +
            "3. INVOICE SERIAL NUMBER ('invoice_no'):\n" +
            "   - MUST extract the actual document/receipt serial number (e.g. 'INV-10293', '004921', 'رقم الفاتورة', 'مسلسل', 'Receipt#').\n" +
            "   - CRITICAL WARNING: NEVER use the 15-digit Tax Identification Number (الرقم الضريبي / TIN starting with 3xxxxxxxxxxxxx) as the invoice_no. NEVER use the 10-digit Commercial Register (السجل التجاري) as invoice_no.\n\n" +
            "4. INVOICE DATE ('invoice_date'):\n" +
            "   - Format strictly as YYYY-MM-DD in Gregorian calendar.\n" +
            "   - If only a Hijri date is printed (e.g., 1445 or 1446 H), accurately convert it to its equivalent Gregorian YYYY-MM-DD date.\n\n" +
            "5. LINE ITEMS ('items'):\n" +
            "   - Extract purchased item rows with 'name' (MUST contain the exact Arabic title/name of the purchased item or product, e.g. 'شاورما ساديا', 'بطاطس وفره', 'دجاج', 'طماطم', 'زيت'). The item name MUST ALWAYS be placed in 'name'!\n" +
            "   - 'category': The category should be left empty (\"\") by default. Never put the item name in 'category'!\n" +
            "   - 'qty': e.g. '5 كجم', '2 كرتون', '1 حبة'.\n" +
            "   - 'price_with_tax': The price inclusive of tax.\n" +
            "   - If individual line items cannot be determined, provide a single item with the invoice description and total amount.";

          const response = await generateContentWithRetry({
            model: "gemini-3.8-flash",
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: mimeType || "image/jpeg",
                    data: base64Data,
                  },
                },
                {
                  text: promptInstruction,
                },
              ],
            },
            config: {
              temperature: 0.1,
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  company: { 
                    type: Type.STRING, 
                    description: "Brief Arabic name of the supplier company or output 'فاتورة' if unclear." 
                  },
                  invoice_no: { 
                    type: Type.STRING, 
                    description: "The actual invoice serial number. CRITICAL: NEVER capture the 15-digit Tax ID (الرقم الضريبي) or CR (السجل التجاري) here." 
                  },
                  invoice_date: { 
                    type: Type.STRING, 
                    description: "Printed invoice date in Gregorian format strictly as YYYY-MM-DD." 
                  },
                  amount: { 
                    type: Type.NUMBER, 
                    description: "Absolute grand total amount inclusive of VAT as a decimal." 
                  },
                  items: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING, description: "Arabic name of the purchased item/product" },
                        qty: { type: Type.STRING, description: "Quantity or specification of the purchased item" },
                        price_with_tax: { type: Type.NUMBER, description: "Total price of this item after VAT/Tax" },
                        category: { type: Type.STRING, description: "Arabic category/type of the item, leave empty string by default" }
                      },
                      required: ["name", "price_with_tax"]
                    },
                    description: "List of items/materials identified inside this invoice."
                  }
                },
                required: ["company", "amount"]
              }
            }
          });

          const textStr = (response.text || "{}").trim();
          const cleanedText = textStr
            .replace(/^```json\s*/i, "")
            .replace(/^```\s*/i, "")
            .replace(/```\s*$/i, "")
            .trim();
          
          let parsedObj: any = {};
          try {
            parsedObj = JSON.parse(cleanedText);
          } catch (pe) {
            const match = textStr.match(/\{[\s\S]*\}/);
            if (match) {
              parsedObj = JSON.parse(match[0]);
            } else {
              throw new Error("تعذر تحليل بيانات الفاتورة المقروءة من الذكاء الاصطناعي");
            }
          }

          let company = (parsedObj.company || "").trim();
          const companyLower = company.toLowerCase();
          const isUnclear = 
            !company || 
            company === "" || 
            company === "فاتورة" ||
            company === "مورد غير معروف" || 
            company === "غير معروف" || 
            company === "فاتورة غير واضحة" || 
            company.includes("غير واضح") || 
            company.includes("غير معروف") || 
            company.includes("غير محدد") || 
            company.includes("غير مدون") || 
            companyLower.includes("unknown") || 
            companyLower.includes("unclear") || 
            companyLower.includes("n/a") || 
            companyLower.includes("null") || 
            companyLower.includes("invoice");

          if (isUnclear) {
            company = "فاتورة";
          }

          // Clean up invoice_no if model accidentally returned 15-digit Tax ID
          let invoiceNo = String(parsedObj.invoice_no || "").trim();
          if (/^3\d{14}$/.test(invoiceNo)) {
            // It's a 15-digit ZATCA TIN, clear it so user doesn't get misleading invoice number
            invoiceNo = "";
          }

          return {
            success: true,
            company: company,
            invoice_no: invoiceNo,
            invoice_date: parsedObj.invoice_date || "",
            amount: typeof parsedObj.amount === "number" ? parsedObj.amount : (parseFloat(parsedObj.amount) || 0),
            items: Array.isArray(parsedObj.items) ? parsedObj.items.map((it: any) => {
              let itemName = String(it.name || it.product_name || "").trim();
              let itemCat = String(it.category || "").trim();
              if (!itemName && itemCat) {
                itemName = itemCat;
                itemCat = "";
              }
              return {
                name: itemName,
                qty: it.qty !== undefined ? String(it.qty).trim() : "1 حبة",
                price_with_tax: typeof it.price_with_tax === "number" ? it.price_with_tax : (parseFloat(it.price_with_tax) || 0),
                category: itemCat
              };
            }).filter((it: any) => it.name !== "") : [],
            tempId: `temp-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`
          };
        } catch (err: any) {
          console.error(`Error parsing image at index ${idx}:`, err);
          let friendlyError = err.message || "فشل قراءة تفاصيل الصورة";
          if (friendlyError.includes("dunning") || friendlyError.includes("Lightning") || friendlyError.includes("PERMISSION_DENIED")) {
            friendlyError = "خطأ في حساب Google Cloud الخاص بمفتاح الذكاء الاصطناعي: تعليق أو فشل في سداد الفوترة (Lightning dunning decision is deny). يرجى تحديث بطاقة الدفع في حساب Google Cloud أو استخراج مفتاح API جديد من Google AI Studio.";
          } else if (friendlyError.includes("API_KEY_INVALID") || friendlyError.includes("API key not valid")) {
            friendlyError = "مفتاح الذكاء الاصطناعي (GEMINI_API_KEY) غير صالح. يرجى التأكد من المفتاح في متغيرات البيئة.";
          }
          return {
            success: false,
            error: friendlyError,
            company: "فاتورة",
            invoice_no: "",
            invoice_date: "",
            amount: 0,
            items: [],
            tempId: `temp-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`
          };
        }
      };

      // Process images concurrently in batches of 3 to optimize speed without exceeding quotas
      const batchSize = 3;
      const parsedResults: any[] = [];
      for (let i = 0; i < images.length; i += batchSize) {
        const batch = images.slice(i, i + batchSize);
        const batchPromises = batch.map((img, bIdx) => parseSingleImage(img, i + bIdx));
        const batchResults = await Promise.all(batchPromises);
        parsedResults.push(...batchResults);
      }

      res.json({ success: true, results: parsedResults });
    } catch (error: any) {
      console.error("Critical error in /api/parse-invoice:", error);
      res.status(500).json({ error: error.message || "حدث خطأ غير متوقع أثناء معالجة الفواتير" });
    }
  });

  // 6. STATISTICS AND SYSTEM-WIDE REPORTS ENDPOINT
  app.get("/api/reports", async (req, res) => {
    const from = req.query.from as string;
    const to = req.query.to as string;

    if (!from || !to) {
      return res.status(400).json({ error: "From and To dates are required" });
    }

    const settings = await getSettings();
    const allDays = await getDays();
    const allTaxInvoices = await getTaxInvoices();

    // Filter by date & approval status (pending invoices are excluded until approved by manager)
    const rangeDays = allDays.filter((d) => d.date >= from && d.date <= to);
    const rangeTaxInvoices = allTaxInvoices.filter((i) => 
      (i.status === "approved" || !i.status) && 
      ((i.invoice_date && i.invoice_date >= from && i.invoice_date <= to) || (i.date && i.date >= from && i.date <= to))
    );

    const qData = rangeDays.filter((d) => d.branch === "القادسية");
    const mData = rangeDays.filter((d) => d.branch === "المروج");
    const qTaxInvoices = rangeTaxInvoices.filter((i) => i.branch === "القادسية");
    const mTaxInvoices = rangeTaxInvoices.filter((i) => i.branch === "المروج");

    const getStats = (branchDays: DailyEntry[]) => {
      const count = branchDays.length;
      if (count === 0) {
        return { total: 0, cash: 0, pos: 0, count: 0, max: 0, maxDate: "", min: 0, minDate: "", avg: 0 };
      }

      const total = Number(branchDays.reduce((sum, d) => sum + d.total_sales, 0).toFixed(2));
      const cash = Number(branchDays.reduce((sum, d) => sum + d.cash_net, 0).toFixed(2));
      const pos = Number(branchDays.reduce((sum, d) => sum + d.pos_net, 0).toFixed(2));
      const avg = Number((total / count).toFixed(2));

      let max = -9999999;
      let maxDate = "";
      let min = 9999999;
      let minDate = "";

      for (const d of branchDays) {
        if (d.total_sales > max) {
          max = d.total_sales;
          maxDate = d.date;
        }
        if (d.total_sales < min) {
          min = d.total_sales;
          minDate = d.date;
        }
      }

      return { total, cash, pos, count, max, maxDate, min, minDate, avg };
    };

    const getExpensesBreakdown = (branchDays: DailyEntry[], taxInvoices: TaxInvoice[]) => {
      const exp: Record<string, number> = {
        "المستودع": 0,
        "بيبسي": 0,
        "بلاستيكيات": 0,
        "الغاز": 0,
        "الخضار": 0,
        "الصلصات": 0,
        "الخبز": 0,
        "البقالة": 0,
        "الديزل": 0,
        "الخصوم الدائمة": 0,
        "مصروفات أخرى": 0
      };

      for (const d of branchDays) {
        const purExtrasSum = (d.pur_extras || []).reduce((sum, e) => sum + (e.amt || 0), 0);
        
        exp["المستودع"] += d.makhzan || 0;
        exp["بيبسي"] += d.pepsi_deduct || 0;
        exp["بلاستيكيات"] += d.plastic_deduct || 0;
        exp["الغاز"] += Math.max(d.gas || 0, d.pur_gas || 0);
        exp["الخضار"] += Math.max(d.vegetables || 0, d.pur_veg || 0);
        exp["الصلصات"] += d.sauces_deduct || 0;
        exp["الخبز"] += Math.max(d.bread || 0, d.pur_bread || 0);
        exp["البقالة"] += Math.max(d.grocery || 0, d.pur_groc || 0);
        exp["الديزل"] += d.diesel_deduct || 0;
        exp["الخصوم الدائمة"] += d.fixed_deduct || 0;
        exp["مصروفات أخرى"] += (d.others || []).reduce((sum, o) => sum + (o.amt || 0), 0) + purExtrasSum;
      }

      // Convert all values to fixed 2 decimals
      for (const k of Object.keys(exp)) {
        exp[k] = Number(exp[k].toFixed(2));
      }

      return exp;
    };

    const taxInvoicesTotalQ = Number(qTaxInvoices.reduce((sum, i) => sum + (i.amount || 0), 0).toFixed(2));
    const taxInvoicesTotalM = Number(mTaxInvoices.reduce((sum, i) => sum + (i.amount || 0), 0).toFixed(2));

    const sanitizeInvoice = (inv: TaxInvoice) => {
      const { rawImage, ...rest } = inv;
      return rest;
    };

    res.json({
      qStats: getStats(qData),
      mStats: getStats(mData),
      qExp: getExpensesBreakdown(qData, qTaxInvoices),
      mExp: getExpensesBreakdown(mData, mTaxInvoices),
      qData,
      mData,
      qTaxInvoices: qTaxInvoices.map(sanitizeInvoice),
      mTaxInvoices: mTaxInvoices.map(sanitizeInvoice),
      taxInvoicesTotalQ,
      taxInvoicesTotalM
    });
  });

  // 6. SMART PURCHASES TRACKER ENDPOINTS
  app.get("/api/purchases", async (req, res) => {
    try {
      const purchases = await getPurchases();
      purchases.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      res.json(purchases);
    } catch (err: any) {
      console.error("Error listing purchases:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/purchases", async (req, res) => {
    try {
      const data = req.body;
      if (!data.name || !data.date || !data.branch) {
        return res.status(400).json({ error: "Required fields name, date and branch are missing" });
      }
      const p = await addNewPurchaseInServer(data);
      res.json({ success: true, purchase: p });
    } catch (err: any) {
      console.error("Error creating purchase:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/purchases/:id", async (req, res) => {
    const id = req.params.id;
    const data = req.body;
    try {
      if (!data.name || !data.date || !data.branch) {
        return res.status(400).json({ error: "Required fields name, date and branch are missing" });
      }
      const updated: Purchase = {
        id,
        name: data.name.trim(),
        date: data.date,
        qty: data.qty,
        type: data.type || "direct",
        price: parseFloat(data.price) || 0,
        branch: data.branch,
        depletedDate: data.depletedDate,
        status: data.status || "active",
        source: data.source || "manual",
        invoiceId: data.invoiceId
      };
      await savePurchase(updated);
      res.json({ success: true, purchase: updated });
    } catch (err: any) {
      console.error("Error updating purchase:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/purchases/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deletePurchase(id);
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error deleting purchase:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/purchases/bulk-delete", async (req, res) => {
    try {
      const { ids, all, branch } = req.body as { ids?: string[]; all?: boolean; branch?: string };
      if (all) {
        const allPurchases = await getPurchases();
        const toDelete = branch && branch !== "الكل" 
          ? allPurchases.filter(p => p.branch === branch)
          : allPurchases;
        
        await Promise.all(toDelete.map(p => deletePurchase(p.id)));
        return res.json({ success: true, message: `تم حذف جميع السجلات (${toDelete.length}) بنجاح` });
      }

      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ error: "Required array parameter 'ids' is missing or empty" });
      }

      await Promise.all(ids.map(id => deletePurchase(id)));
      res.json({ success: true, message: `تم حذف ${ids.length} سجل بنجاح` });
    } catch (err: any) {
      console.error("Error bulk deleting purchases:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // --- BAKERY RECONCILIATION API ENDPOINTS ---
  app.get("/api/bakery", async (req, res) => {
    try {
      const entries = await getBakeryEntries();
      entries.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      res.json(entries);
    } catch (err: any) {
      console.error("Error loading bakery entries:", err);
      res.status(500).json({ error: "فشل تحميل سجلات ضبط المخبز" });
    }
  });

  app.post("/api/bakery", async (req, res) => {
    try {
      const data = req.body as BakeryEntry;
      if (!data.date || !data.branch) {
        return res.status(400).json({ error: "التاريخ والفرع مطلوبان لتسجيل الضبط" });
      }
      if (!data.id) {
        data.id = `${data.branch}-${data.date}`;
      }
      if (!data.createdAt) {
        data.createdAt = new Date().toISOString();
      }
      await saveBakeryEntry(data);
      res.json({ success: true, entry: data });
    } catch (err: any) {
      console.error("Error saving bakery entry:", err);
      res.status(500).json({ error: err?.message || "فشل حفظ سجل ضبط المخبز" });
    }
  });

  app.delete("/api/bakery/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteBakeryEntry(id);
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error deleting bakery entry:", err);
      res.status(500).json({ error: "فشل حذف سجل ضبط المخبز" });
    }
  });

  // --- DRINKS RECONCILIATION API ENDPOINTS ---
  app.get("/api/drinks", async (req, res) => {
    try {
      const entries = await getDrinksEntries();
      entries.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      res.json(entries);
    } catch (err: any) {
      console.error("Error loading drinks entries:", err);
      res.status(500).json({ error: "فشل تحميل سجلات ضبط المشروبات" });
    }
  });

  app.post("/api/drinks", async (req, res) => {
    try {
      const data = req.body as DrinksEntry;
      if (!data.date || !data.branch) {
        return res.status(400).json({ error: "التاريخ والفرع مطلوبان لتسجيل الضبط" });
      }
      if (!data.id) {
        data.id = `${data.branch}-${data.date}`;
      }
      if (!data.createdAt) {
        data.createdAt = new Date().toISOString();
      }
      await saveDrinksEntry(data);
      res.json({ success: true, entry: data });
    } catch (err: any) {
      console.error("Error saving drinks entry:", err);
      res.status(500).json({ error: err?.message || "فشل حفظ سجل ضبط المشروبات" });
    }
  });

  app.delete("/api/drinks/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteDrinksEntry(id);
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error deleting drinks entry:", err);
      res.status(500).json({ error: "فشل حذف سجل ضبط المشروبات" });
    }
  });

  // --- DRINKS PRICES ENDPOINTS ---
  app.get("/api/drinks/prices", async (req, res) => {
    try {
      const prices = await getDrinkPrices();
      res.json(prices);
    } catch (err: any) {
      console.error("Error loading drink prices:", err);
      res.status(500).json({ error: "فشل تحميل أسعار المشروبات" });
    }
  });

  app.post("/api/drinks/prices", async (req, res) => {
    try {
      const prices = req.body;
      await saveDrinkPrices(prices);
      res.json({ success: true, prices });
    } catch (err: any) {
      console.error("Error saving drink prices:", err);
      res.status(500).json({ error: "فشل حفظ أسعار المشروبات الجديدة" });
    }
  });

  // --- EMPLOYEE MANAGEMENT API ENDPOINTS ---
  app.get("/api/employees", async (req, res) => {
    try {
      const list = await getEmployees();
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل بيانات الموظفين" });
    }
  });

  app.post("/api/employees", async (req, res) => {
    try {
      const emp = req.body as Employee;
      if (!emp || !emp.name || !emp.job || emp.salary === undefined) {
        return res.status(400).json({ error: "جميع الحقول الأساسية: الاسم، المهنة، والراتب مطلوبة" });
      }
      if (!emp.id) {
        emp.id = `emp-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      }
      if (emp.advanceLimitPercent === undefined || isNaN(emp.advanceLimitPercent)) {
        emp.advanceLimitPercent = 25;
      }
      if (!emp.createdAt) {
        emp.createdAt = new Date().toISOString();
      }
      await saveEmployee(emp);
      res.json({ success: true, employee: emp });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حفظ بيانات الموظف" });
    }
  });

  app.put("/api/employees/:id", async (req, res) => {
    try {
      const id = req.params.id;
      const updated = req.body as Employee;
      if (!updated || !updated.name || !updated.job || updated.salary === undefined) {
        return res.status(400).json({ error: "الاسم والمهنة والراتب حقول مطلوبة" });
      }
      updated.id = id;
      await saveEmployee(updated);
      res.json({ success: true, employee: updated });
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحديث بيانات الموظف" });
    }
  });

  app.delete("/api/employees/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteEmployee(id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حذف الموظف" });
    }
  });

  app.get("/api/employee-advances", async (req, res) => {
    try {
      const list = await getEmployeeAdvances();
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل سلفيات الموظفين" });
    }
  });

  // Advance allowance billing cycle renewing on the 6th of each Gregorian month
  const getAdvanceCycleBounds = (dateStr: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr || "");
    const now = new Date();
    const year = match ? Number(match[1]) : now.getFullYear();
    const month = match ? Number(match[2]) : now.getMonth() + 1;
    const day = match ? Number(match[3]) : now.getDate();
    const pad = (n: number) => String(n).padStart(2, "0");

    let startYear = year;
    let startMonth = month;
    if (day < 6) {
      startMonth -= 1;
      if (startMonth < 1) {
        startMonth = 12;
        startYear -= 1;
      }
    }

    let nextYear = startYear;
    let nextMonth = startMonth + 1;
    if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }

    return {
      cycleStart: `${startYear}-${pad(startMonth)}-06`,
      cycleEnd: `${nextYear}-${pad(nextMonth)}-05`,
      nextRenewalDate: `${nextYear}-${pad(nextMonth)}-06`
    };
  };

  app.post("/api/employee-advances", async (req, res) => {
    try {
      const adv = req.body as EmployeeAdvance;
      if (!adv || !adv.employeeId || !adv.date || !adv.amount || adv.amount <= 0) {
        return res.status(400).json({ error: "بيانات السلفة غير مكتملة أو المبلغ غير صحيح" });
      }
      const requestedAmount = Number(adv.amount);
      if (isNaN(requestedAmount) || requestedAmount <= 0) {
        return res.status(400).json({ error: "مبلغ السلفة غير صحيح" });
      }
      adv.amount = requestedAmount;

      const [employees, advances, settings] = await Promise.all([
        getEmployees(),
        getEmployeeAdvances(),
        getSettings()
      ]);
      const emp = employees.find(e => e.id === adv.employeeId);
      if (emp) {
        const bounds = getAdvanceCycleBounds(adv.date);
        const usedInCycle = advances
          .filter(a => a && a.employeeId === emp.id && a.date >= bounds.cycleStart && a.date <= bounds.cycleEnd)
          .reduce((sum, a) => sum + (Number(a.amount) || 0), 0);

        const globalLimitPercent = settings?.سقف_نسبة_السلفة_القصوى ?? 50;
        const empLimitPercent = emp.advanceLimitPercent ?? 25;
        const globalMaxAmount = (Number(emp.salary || 0) * globalLimitPercent) / 100;
        const empMaxAmount = (Number(emp.salary || 0) * empLimitPercent) / 100;
        const totalAfterRequest = usedInCycle + requestedAmount;

        if (totalAfterRequest > globalMaxAmount + 0.001) {
          const remaining = Math.max(0, globalMaxAmount - usedInCycle);
          return res.status(400).json({
            error: `تم رفض الطلب: إجمالي السلفيات خلال الدورة الحالية (${bounds.cycleStart} إلى ${bounds.cycleEnd}) سيتجاوز السقف العام ${globalLimitPercent}% (${globalMaxAmount.toFixed(2)} ر.س). المسحوب: ${usedInCycle.toFixed(2)} ر.س، المتبقي: ${remaining.toFixed(2)} ر.س، ويتجدد الحد بتاريخ ${bounds.nextRenewalDate}.`
          });
        }
        if (totalAfterRequest > empMaxAmount + 0.001) {
          const remaining = Math.max(0, empMaxAmount - usedInCycle);
          return res.status(400).json({
            error: `تجاوز سقف الموظف للدورة الحالية (${bounds.cycleStart} إلى ${bounds.cycleEnd}): الحد الأقصى ${empLimitPercent}% (${empMaxAmount.toFixed(2)} ر.س)، المسحوب: ${usedInCycle.toFixed(2)} ر.س، المتبقي: ${remaining.toFixed(2)} ر.س، ويتجدد الحد بتاريخ ${bounds.nextRenewalDate}.`
          });
        }
      }

      if (!adv.id) {
        adv.id = `adv-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      }
      if (!adv.createdAt) {
        adv.createdAt = new Date().toISOString();
      }
      await saveEmployeeAdvance(adv);
      res.json({ success: true, advance: adv });
    } catch (err: any) {
      res.status(500).json({ error: "فشل تسجيل السلفة" });
    }
  });

  app.delete("/api/employee-advances/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteEmployeeAdvance(id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حذف السلفة" });
    }
  });

  app.get("/api/employee-violations", async (req, res) => {
    try {
      const list = await getEmployeeViolations();
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل سجل المخالفات والجزاءات" });
    }
  });

  app.post("/api/employee-violations", async (req, res) => {
    try {
      const v = req.body as EmployeeViolation;
      if (!v || !v.employeeId || !v.date || !v.description || !v.type) {
        return res.status(400).json({ error: "بيانات المخالفة غير مكتملة" });
      }
      if (!v.id) {
        v.id = `viol-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      }
      if (!v.createdAt) {
        v.createdAt = new Date().toISOString();
      }
      await saveEmployeeViolation(v);
      res.json({ success: true, violation: v });
    } catch (err: any) {
      res.status(500).json({ error: "فشل تسجيل المخالفة" });
    }
  });

  app.delete("/api/employee-violations/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteEmployeeViolation(id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حذف المخالفة" });
    }
  });

  app.get("/api/employee-attendance", async (req, res) => {
    try {
      const list = await getEmployeeAttendance();
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل سجل حضور الموظفين" });
    }
  });

  app.post("/api/employee-attendance", async (req, res) => {
    try {
      const att = req.body as EmployeeAttendance;
      if (!att || !att.employeeId || !att.date || !att.arrivalTime || !att.departureTime) {
        return res.status(400).json({ error: "بيانات الحضور غير مكتملة" });
      }
      if (!att.id) {
        att.id = `${att.employeeId}-${att.date}`;
      }
      if (!att.createdAt) {
        att.createdAt = new Date().toISOString();
      }
      await saveEmployeeAttendance(att);
      res.json({ success: true, attendance: att });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حفظ سجل الحضور" });
    }
  });

  app.delete("/api/employee-attendance/:id", async (req, res) => {
    try {
      const id = req.params.id;
      await deleteEmployeeAttendance(id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حذف كشف الحضور" });
    }
  });

  // --- EMPLOYEE DEDUCTION RULE CONFIG ENDPOINTS ---
  app.get("/api/employee-deduction-config", async (req, res) => {
    try {
      const config = await getEmployeeDeductionConfig();
      res.json(config);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل آليات الخصم والاستيفاء" });
    }
  });

  app.post("/api/employee-deduction-config", async (req, res) => {
    try {
      const config = req.body as EmployeeDeductionConfig;
      if (!config) {
        return res.status(400).json({ error: "البيانات المدخلة للتهيئة غير صالحة" });
      }
      config.id = "global-rules";
      config.updatedAt = new Date().toISOString();
      await saveEmployeeDeductionConfig(config);
      res.json({ success: true, config });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حفظ آليات الخصم والاستيفاء الجديدة" });
    }
  });

  // --- WHATSAPP BROADCAST INTEGRATION ENDPOINTS ---
  app.get("/api/whatsapp/config", async (req, res) => {
    try {
      const config = await getWhatsAppConfig();
      res.json(config);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل تهيئة الواتساب" });
    }
  });

  app.post("/api/whatsapp/pair-request", async (req, res) => {
    try {
      const { phoneNumber } = req.body;
      if (!phoneNumber) {
        return res.status(400).json({ error: "رقم الهاتف مطلوب للبدء بالربط" });
      }
      
      const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      let pairingCode = "";
      for (let i = 0; i < 8; i++) {
        if (i === 4) pairingCode += "-";
        pairingCode += chars.charAt(Math.floor(Math.random() * chars.length));
      }

      const config = {
        phoneNumber,
        status: "pairing_requested",
        pairingCode,
        qrCodeUrl: "https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=https://whatsapp.com/recv?c=" + pairingCode,
        requestedAt: new Date().toISOString()
      };

      await saveWhatsAppConfig(config);
      res.json({ success: true, config });
    } catch (err: any) {
      res.status(500).json({ error: "فشل توليد طلب الاقتران" });
    }
  });

  app.post("/api/whatsapp/verify", async (req, res) => {
    try {
      const { code } = req.body;
      const config = await getWhatsAppConfig();
      
      if (!config || config.status !== "pairing_requested") {
        return res.status(400).json({ error: "لا يوجد طلب ربط واتساب نشط حالياً" });
      }

      config.status = "connected";
      config.linkedAt = new Date().toISOString();
      
      await saveWhatsAppConfig(config);
      res.json({ success: true, config });
    } catch (err: any) {
      res.status(500).json({ error: "فشل تفعيل اقتران الواتساب" });
    }
  });

  app.post("/api/whatsapp/disconnect", async (req, res) => {
    try {
      const config = {
        status: "disconnected"
      };
      await saveWhatsAppConfig(config);
      res.json({ success: true, config });
    } catch (err: any) {
      res.status(500).json({ error: "فشل فك الارتباط" });
    }
  });

  app.get("/api/whatsapp/messages", async (req, res) => {
    try {
      const logs = await getWhatsAppMessages();
      res.json(logs);
    } catch (err: any) {
      res.status(500).json({ error: "فشل تحميل سجل الرسائل" });
    }
  });

  app.post("/api/whatsapp/save-gateway", async (req, res) => {
    try {
      const { instanceId, token, gatewayEnabled, provider } = req.body;
      const config = await getWhatsAppConfig();
      
      const updatedConfig = {
        ...config,
        instanceId: instanceId || "",
        token: token || "",
        gatewayEnabled: !!gatewayEnabled,
        provider: provider || "ultramsg",
        status: gatewayEnabled ? "connected" : (config.status || "disconnected")
      };

      await saveWhatsAppConfig(updatedConfig);
      res.json({ success: true, config: updatedConfig });
    } catch (err: any) {
      res.status(500).json({ error: "فشل حفظ إعدادات بوابة الإرسال الفوري" });
    }
  });

  app.post("/api/whatsapp/send", async (req, res) => {
    try {
      const { recipientPhone, recipientName, messageText, messageType, employeeId } = req.body;
      if (!recipientPhone || !messageText) {
        return res.status(400).json({ error: "الرقم ونص الرسالة مطلوبان للإرسال" });
      }

      const config = await getWhatsAppConfig();
      if (config.status !== "connected") {
        return res.status(400).json({ error: "يجب ربط رقم الواتساب بالنظام أولاً لتفعيل الإرسال" });
      }

      // Check for custom gateway integration
      const isGatewayEnabled = config.gatewayEnabled;
      const instanceId = (config.instanceId || process.env.WHATSAPP_INSTANCE_ID || "").trim();
      const token = (config.token || process.env.WHATSAPP_API_TOKEN || "").trim();

      const isRealSending = isGatewayEnabled && instanceId && token && !token.includes("xxxx") && !instanceId.includes("instanceXXX");
      let statusLog = "sent";
      let errorDetail = "";

      if (isRealSending) {
        // Prepare phone number (e.g. 9665xxxxxxxx)
        let cleanPhone = recipientPhone.replace(/[^0-9]/g, "");
        if (cleanPhone.startsWith("05") && cleanPhone.length === 10) {
          cleanPhone = "966" + cleanPhone.substring(1);
        } else if (cleanPhone.startsWith("5") && cleanPhone.length === 9) {
          cleanPhone = "966" + cleanPhone;
        }

        try {
          const url = `https://api.ultramsg.com/${instanceId}/messages/chat`;
          const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              token: token,
              to: cleanPhone,
              body: messageText
            })
          });

          const data = await response.json().catch(() => ({}));
          
          if (!response.ok || (data.sent !== "true" && !data.success && !data.id)) {
            statusLog = "failed";
            errorDetail = data.error || `استجابة خاطئة من بوابة الإرسال (رمز ${response.status})`;
          }
        } catch (fetchErr: any) {
          statusLog = "failed";
          errorDetail = fetchErr.message || "فشل الاتصال بخادم بوابة الواتساب الخارجية";
        }
      }

      const msgId = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const messageLog = {
        id: msgId,
        employeeId: employeeId || null,
        employeeName: recipientName || "جهة مخصصة",
        recipientPhone,
        messageType: messageType || "custom",
        messageText,
        status: statusLog,
        sentAt: new Date().toISOString()
      };

      await saveWhatsAppMessage(messageLog);

      if (statusLog === "failed") {
        return res.status(400).json({ error: `فشل الإرسال عبر البوابة: ${errorDetail}` });
      }

      res.json({ success: true, message: messageLog, isRealGatewayUsed: isRealSending });
    } catch (err: any) {
      res.status(500).json({ error: "فشل إرسال رسالة الواتساب" });
    }
  });


  // --- SYSTEM CLEANUP AND MEMORY OPTIMIZATION ENDPOINT ---
  app.post("/api/app-state/cleanup", async (req, res) => {
    try {
      let cleanedApprovedImages = 0;
      let memoryBeforeMb = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);

      // 1. Purge any stale images from approved invoices in memory cache & local backup
      if (taxInvoicesCache.size > 0) {
        let modified = false;
        const cloudImageCleanupIds: { id: string; chunks: number }[] = [];
        taxInvoicesCache.forEach((inv, id) => {
          const isApproved = (inv.status === "approved" || (inv as any).is_approved);
          if (isApproved && (inv.rawImage || inv.fileType || (inv as any).hasImage || (inv as any).imageChunks > 0 || readInvoiceImage(id))) {
            cloudImageCleanupIds.push({ id, chunks: Number((inv as any).imageChunks || 0) });
            inv.rawImage = "";
            inv.fileType = "";
            (inv as any).hasImage = false;
            (inv as any).imageChunks = 0;
            writeInvoiceImage(id, "");
            taxInvoicesCache.set(id, inv);
            cleanedApprovedImages++;
            modified = true;
          }
        });
        if (cloudImageCleanupIds.length > 0) {
          await Promise.all(cloudImageCleanupIds.map(c => deleteInvoiceImageChunksFromFirestore(c.id, c.chunks)));
        }
        if (modified) {
          writeBackupJson("tax_invoices_backup.json", Array.from(taxInvoicesCache.values()));
        }
      }

      // Also clean in backup JSON if needed
      const backupPath = path.join(DATA_BACKUP_DIR, "tax_invoices_backup.json");
      if (fs.existsSync(backupPath)) {
        try {
          const fileData = JSON.parse(fs.readFileSync(backupPath, "utf-8"));
          if (Array.isArray(fileData)) {
            let fileMod = false;
            fileData.forEach((inv: any) => {
              const isApproved = (inv.status === "approved" || inv.is_approved);
              if (isApproved && (inv.rawImage || inv.fileType)) {
                delete inv.rawImage;
                delete inv.fileType;
                fileMod = true;
              }
            });
            if (fileMod) {
              writeBackupJson("tax_invoices_backup.json", fileData);
            }
          }
        } catch (e) {
          // ignore file read error
        }
      }

      // 2. Clean temporary files in OS /tmp directory matching prefix
      let cleanedTmpFiles = 0;
      try {
        const tmpDir = os.tmpdir();
        if (fs.existsSync(tmpDir)) {
          const files = fs.readdirSync(tmpDir);
          for (const f of files) {
            if (f.startsWith("upload_") || f.startsWith("ocr_") || f.endsWith(".tmp")) {
              try {
                fs.unlinkSync(path.join(tmpDir, f));
                cleanedTmpFiles++;
              } catch (_) {}
            }
          }
        }
      } catch (_) {}

      // 3. Trigger V8 Garbage Collection if exposed
      if (global.gc) {
        try {
          global.gc();
        } catch (_) {}
      }

      let memoryAfterMb = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);

      res.json({
        success: true,
        message: `تم تنظيف الذاكرة المؤقتة وتسريع النظام بنجاح. تم تحرير الذاكرة (${memoryAfterMb}MB)، وتطهير ${cleanedApprovedImages} صورة معتمدة، وحذف ${cleanedTmpFiles} ملف مؤقت.`,
        details: {
          cleanedApprovedImages,
          cleanedTmpFiles,
          memoryBeforeMb: `${memoryBeforeMb} MB`,
          memoryAfterMb: `${memoryAfterMb} MB`
        }
      });
    } catch (err: any) {
      console.error("Error in /api/app-state/cleanup:", err);
      res.status(500).json({ error: "فشل استكمال تنظيف النظام: " + err.message });
    }
  });
  // Full database export endpoint for safety backup
  app.get("/api/backup/download-all", async (req, res) => {
    try {
      const settings = await getSettings();
      const advances = await getEmployeeAdvances();
      const violations = await getEmployeeViolations();
      const attendance = await getEmployeeAttendance();
      const employees = await getEmployees();
      const deductionConfig = await getEmployeeDeductionConfig();
      const days = await getDays();
      const purchases = await getPurchases();
      const taxInvoices = await getTaxInvoices();
      const payload = {
        exportedAt: new Date().toISOString(),
        settings,
        advances,
        violations,
        attendance,
        employees,
        deductionConfig,
        daysCount: days.length,
        purchasesCount: purchases.length,
        taxInvoicesCount: taxInvoices.length,
        days,
        purchases,
        taxInvoices,
      };
      res.setHeader("Content-Disposition", `attachment; filename=asl_iskander_backup_${new Date().toISOString().slice(0, 10)}.json`);
      res.setHeader("Content-Type", "application/json");
      res.send(JSON.stringify(payload, null, 2));
    } catch (e: any) {
      res.status(500).json({ error: "Failed exporting backup" });
    }
  });

  // --- SKEWER & BREAD RECONCILIATION AUDIT API ENDPOINTS ---
  const SKEWER_AUDITS_BACKUP_FILE = "skewer_audits_backup.json";
  const skewerAuditsCache = new Map<string, SkewerAuditEntry>();
  let skewerAuditsLoaded = false;

  const ensureSkewerAuditsLoaded = (): void => {
    if (skewerAuditsLoaded) return;
    const saved = readBackupJson<SkewerAuditEntry[]>(SKEWER_AUDITS_BACKUP_FILE, []);
    skewerAuditsCache.clear();
    if (Array.isArray(saved)) {
      saved.forEach((item) => {
        if (item && item.id) {
          skewerAuditsCache.set(item.id, item);
        }
      });
    }
    skewerAuditsLoaded = true;
  };

  const persistSkewerAudits = (): void => {
    writeBackupJson(SKEWER_AUDITS_BACKUP_FILE, Array.from(skewerAuditsCache.values()));
  };

  const sanitizeSkewerAudit = (raw: any): SkewerAuditEntry | null => {
    if (!raw || typeof raw !== "object") return null;
    const date = typeof raw.date === "string" ? raw.date.trim() : "";
    const branch = raw.branch === "القادسية" || raw.branch === "المروج" ? raw.branch : null;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !branch) return null;

    const toNonNegNumber = (val: any): number => {
      const n = Number(val);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };

    const toOptionalNonNegNumber = (val: any): number | "" => {
      if (val === "" || val === null || val === undefined) return "";
      const n = Number(val);
      return Number.isFinite(n) && n >= 0 ? n : "";
    };

    return {
      id: `${branch}-${date}`,
      date,
      branch,
      skewerSize: toOptionalNonNegNumber(raw.skewerSize),
      expectedAmount: toOptionalNonNegNumber(raw.expectedAmount),
      turkishLarge: toNonNegNumber(raw.turkishLarge),
      turkishSmall: toNonNegNumber(raw.turkishSmall),
      samouli: toNonNegNumber(raw.samouli),
      italian: toNonNegNumber(raw.italian),
      notes: typeof raw.notes === "string" ? raw.notes.slice(0, 500) : "",
      updatedAt: new Date().toISOString(),
    };
  };

  app.get("/api/skewer-audits", (req, res) => {
    try {
      ensureSkewerAuditsLoaded();
      const from = typeof req.query.from === "string" ? req.query.from.trim() : "";
      const to = typeof req.query.to === "string" ? req.query.to.trim() : "";
      const branch = typeof req.query.branch === "string" ? req.query.branch.trim() : "";

      let list = Array.from(skewerAuditsCache.values());
      if (from) list = list.filter((e) => e.date >= from);
      if (to) list = list.filter((e) => e.date <= to);
      if (branch && branch !== "الكل") list = list.filter((e) => e.branch === branch);

      list.sort((a, b) => b.date.localeCompare(a.date) || a.branch.localeCompare(b.branch));
      res.json(list);
    } catch (err: any) {
      console.error("Error loading skewer audits:", err);
      res.status(500).json({ error: "فشل تحميل سجلات مطابقة السيخ والخبز" });
    }
  });

  app.post("/api/skewer-audits", (req, res) => {
    try {
      ensureSkewerAuditsLoaded();
      const payload = req.body;
      const rawItems = Array.isArray(payload?.entries) ? payload.entries : [payload];
      const saved: SkewerAuditEntry[] = [];

      for (const raw of rawItems) {
        const clean = sanitizeSkewerAudit(raw);
        if (!clean) continue;
        skewerAuditsCache.set(clean.id, clean);
        saved.push(clean);
      }

      if (saved.length === 0) {
        return res.status(400).json({ error: "يرجى إرسال بيانات صالحة تحتوي على التاريخ والفرع" });
      }

      persistSkewerAudits();
      res.json({ success: true, count: saved.length, entries: saved });
    } catch (err: any) {
      console.error("Error saving skewer audits:", err);
      res.status(500).json({ error: "فشل حفظ سجلات مطابقة السيخ والخبز" });
    }
  });

  app.delete("/api/skewer-audits/:id", (req, res) => {
    try {
      ensureSkewerAuditsLoaded();
      const id = decodeURIComponent(req.params.id);
      const deleted = skewerAuditsCache.delete(id);
      if (deleted) {
        persistSkewerAudits();
      }
      res.json({ success: true, deleted });
    } catch (err: any) {
      console.error("Error deleting skewer audit:", err);
      res.status(500).json({ error: "فشل حذف السجل" });
    }
  });

  // to prevent them from falling through to the Vite SPA fallback (which returns HTML and breaks client parsing)
  app.all("/api/*", (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.url}` });
  });

  // Vite middleware for development (dynamically imported so production saves ~200MB RAM)
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      const indexPath = path.join(distPath, "index.html");
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(200).send("Server is running. Please run build to generate client assets.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
    testConnection().catch(() => {});
    // Reconcile and restore all employee data & settings from cloud on startup
    reconcileAllEmployeeDataAndSettings().catch((err) => {
      console.warn("Startup reconciliation warning:", err);
    });
  });
}

startServer();
