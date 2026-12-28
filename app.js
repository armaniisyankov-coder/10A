(() => {
  "use strict";

  const CONFIG = window.APP_CONFIG || {};
  const TIMEZONE = CONFIG.timezone || "Asia/Tashkent";
  const STORAGE_KEY = CONFIG.storageKey || "timetable_10a_v2";
  const LEGACY_STORAGE_KEY = "timetable_10a_v1";
  const TOKEN_STORAGE_KEY = `${STORAGE_KEY}_remote_token`;
  const ROOT_PIN = String(CONFIG.rootPin ?? "1010");
  const REMOTE = Object.assign(
    {
      provider: "none",
      readUrl: "",
      writeUrl: "",
      writeMethod: "PUT",
      gistId: "",
      gistFilename: "schedule-10a.json",
      headers: {},
      pollIntervalMs: 5 * 60 * 1000
    },
    CONFIG.remote || {}
  );

  const DAY_NAMES = {
    1: "Понедельник",
    2: "Вторник",
    3: "Среда",
    4: "Четверг",
    5: "Пятница"
  };

  const WEEKDAY_MAP = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6
  };

  const TZ_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });

  const RU_TIME_FMT = new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });

  const RU_DATE_FMT = new Intl.DateTimeFormat("ru-RU", {
    timeZone: TIMEZONE,
    weekday: "short",
    day: "numeric",
    month: "short"
  });

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function sanitizeTimeStr(val, fallback) {
    if (typeof val !== "string") return fallback;
    const match = val.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return fallback;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  function sanitizeBellSchedule(rawBells) {
    const fallback = deepClone(window.DEFAULT_DATA.bellSchedule);
    if (!Array.isArray(rawBells) || rawBells.length === 0) return fallback;

    const clean = [];
    const seen = new Set();

    rawBells.forEach((b, idx) => {
      if (!b || typeof b !== "object") return;
      const num = Math.max(1, Math.min(20, parseInt(b.num, 10) || idx + 1));
      if (seen.has(num)) return;
      seen.add(num);
      const start = sanitizeTimeStr(b.start, "");
      const end = sanitizeTimeStr(b.end, "");
      if (!start || !end) return;
      clean.push({ num, start, end });
    });

    clean.sort((a, b) => a.num - b.num);
    return clean.length ? clean : fallback;
  }

  function sanitizeLessonsDay(rawList) {
    if (!Array.isArray(rawList)) return [];
    const clean = [];
    rawList.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const num = Math.max(1, Math.min(20, parseInt(item.num, 10) || idx + 1));
      const name = String(item.name ?? "").trim().slice(0, 120) || "—";
      const room = String(item.room ?? "").trim().slice(0, 80) || "—";
      const note = String(item.note ?? "").trim().slice(0, 220);
      const isReplacement = Boolean(item.isReplacement);
      clean.push({ num, name, room, note, isReplacement });
    });
    return clean;
  }

  function sanitizeScheduleData(raw) {
    const base = deepClone(window.DEFAULT_DATA);
    if (!raw || typeof raw !== "object") return base;

    // Поддержка старого формата (где в корне сразу лежат ключи 1..5)
    const isLegacyMap = !raw.timetable && (Array.isArray(raw[1]) || Array.isArray(raw["1"]));
    const rawTimetable = isLegacyMap ? raw : raw.timetable;

    const bellSchedule = sanitizeBellSchedule(raw.bellSchedule);
    const timetable = {};
    for (let d = 1; d <= 5; d += 1) {
      const sourceDay = rawTimetable && (rawTimetable[d] ?? rawTimetable[String(d)]);
      timetable[d] = Array.isArray(sourceDay) ? sanitizeLessonsDay(sourceDay) : base.timetable[d];
    }

    const dayNotes = {};
    const rawNotes = raw.dayNotes && typeof raw.dayNotes === "object" ? raw.dayNotes : {};
    for (let d = 1; d <= 5; d += 1) {
      const note = rawNotes[d] ?? rawNotes[String(d)] ?? "";
      dayNotes[d] = String(note).trim().slice(0, 400);
    }

    return {
      schemaVersion: 2,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      bellSchedule,
      timetable,
      dayNotes
    };
  }

  function loadLocalData() {
    try {
      const rawV2 = localStorage.getItem(STORAGE_KEY);
      if (rawV2) {
        return { data: sanitizeScheduleData(JSON.parse(rawV2)), source: "local" };
      }
      const rawLegacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (rawLegacy) {
        const migrated = sanitizeScheduleData(JSON.parse(rawLegacy));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        return { data: migrated, source: "local" };
      }
    } catch (_e) {
      // ignore corrupted storage
    }
    return { data: sanitizeScheduleData(window.DEFAULT_DATA), source: "default" };
  }

  function persistLocalData(data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return true;
    } catch (_e) {
      return false;
    }
  }

  // ===== Состояние приложения =====
  const loaded = loadLocalData();
  let appData = loaded.data;
  let dataSource = loaded.source; // "default" | "local" | "remote"

  let serverOffsetMs = 0;
  let timeSyncState = "pending"; // "pending" | "synced" | "fallback"
  let timeSyncLabel = "Синхронизация…";
  let lastTashkentDateKey = null;
  let lastRenderedHighlightKey = null;
  let userPickedDayManually = false;

  function getActualNow() {
    return new Date(Date.now() + serverOffsetMs);
  }

  function getTashkentParts(date) {
    const parts = TZ_PARTS_FMT.formatToParts(date);
    const map = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = p.value;
    }
    const dayOfWeek = WEEKDAY_MAP[map.weekday] ?? 1;
    const hour = parseInt(map.hour, 10) || 0;
    const minute = parseInt(map.minute, 10) || 0;
    const second = parseInt(map.second, 10) || 0;
    return {
      dayOfWeek,
      hour,
      minute,
      second,
      curSec: hour * 3600 + minute * 60 + second,
      dateKey: `${map.year}-${map.month}-${map.day}`
    };
  }

  function parseTimeToSec(tStr) {
    if (typeof tStr !== "string" || !tStr.includes(":")) return -1;
    const [h, m] = tStr.split(":").map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return -1;
    return h * 3600 + m * 60;
  }

  function formatSec(seconds) {
    const safe = Math.max(0, Math.floor(seconds));
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    if (h > 0) {
      return `${h}ч ${String(m).padStart(2, "0")}м ${String(s).padStart(2, "0")}с`;
    }
    return `${m}м ${String(s).padStart(2, "0")}с`;
  }

  function getDefaultSelectedDay(dayOfWeek) {
    return dayOfWeek >= 1 && dayOfWeek <= 5 ? dayOfWeek : 1;
  }

  const initParts = getTashkentParts(getActualNow());
  lastTashkentDateKey = initParts.dateKey;
  let selectedDay = getDefaultSelectedDay(initParts.dayOfWeek);

  // ===== DOM ссылки =====
  const el = {
    titleBtn: document.getElementById("titleBtn"),
    clock: document.getElementById("clock"),
    dateStr: document.getElementById("dateStr"),
    syncDot: document.getElementById("syncDot"),
    syncStatus: document.getElementById("syncStatus"),
    syncIndicator: document.getElementById("syncIndicator"),
    statusBadge: document.getElementById("statusBadge"),
    statusTitle: document.getElementById("statusTitle"),
    statusDesc: document.getElementById("statusDesc"),
    dataSourcePill: document.getElementById("dataSourcePill"),

    teleLessonLabel: document.getElementById("teleLessonLabel"),
    teleLessonValue: document.getElementById("teleLessonValue"),
    teleLessonSub: document.getElementById("teleLessonSub"),
    teleTimerLabel: document.getElementById("teleTimerLabel"),
    statusCountdown: document.getElementById("statusCountdown"),
    teleTimerSub: document.getElementById("teleTimerSub"),
    teleRoomLabel: document.getElementById("teleRoomLabel"),
    teleRoomValue: document.getElementById("teleRoomValue"),
    teleRoomSub: document.getElementById("teleRoomSub"),

    selectedDayLabel: document.getElementById("selectedDayLabel"),
    daysNav: document.getElementById("daysNav"),
    dayButtons: Array.from(document.querySelectorAll(".day-btn")),
    dayNoteBanner: document.getElementById("dayNoteBanner"),
    dayNoteText: document.getElementById("dayNoteText"),
    lessonsContainer: document.getElementById("lessonsContainer"),

    rootPanel: document.getElementById("rootPanel"),
    rootDayChip: document.getElementById("rootDayChip"),
    rootTabs: Array.from(document.querySelectorAll(".root-tab")),
    rootPanes: Array.from(document.querySelectorAll(".root-tab-pane")),
    dayNoteInput: document.getElementById("dayNoteInput"),
    rootEditor: document.getElementById("rootEditor"),
    bellsEditor: document.getElementById("bellsEditor"),
    addLessonBtn: document.getElementById("addLessonBtn"),
    saveRootBtn: document.getElementById("saveRootBtn"),
    addBellBtn: document.getElementById("addBellBtn"),
    saveBellsBtn: document.getElementById("saveBellsBtn"),
    exportJsonBtn: document.getElementById("exportJsonBtn"),
    copyJsonBtn: document.getElementById("copyJsonBtn"),
    importJsonBtn: document.getElementById("importJsonBtn"),
    importJsonFile: document.getElementById("importJsonFile"),
    jsonTransferBox: document.getElementById("jsonTransferBox"),
    applyJsonTextBtn: document.getElementById("applyJsonTextBtn"),
    resetRootBtn: document.getElementById("resetRootBtn"),
    closeRootBtn: document.getElementById("closeRootBtn"),
    remoteStatusText: document.getElementById("remoteStatusText"),
    remoteTokenInput: document.getElementById("remoteTokenInput"),
    saveTokenBtn: document.getElementById("saveTokenBtn"),
    pullRemoteBtn: document.getElementById("pullRemoteBtn"),
    pushRemoteBtn: document.getElementById("pushRemoteBtn"),
    rootToast: document.getElementById("rootToast"),

    pinModal: document.getElementById("pinModal"),
    pinForm: document.getElementById("pinForm"),
    pinInput: document.getElementById("pinInput"),
    pinError: document.getElementById("pinError"),
    pinCancelBtn: document.getElementById("pinCancelBtn"),
    pinCancelX: document.getElementById("pinCancelX")
  };

  if (CONFIG.classTitle) {
    el.titleBtn.textContent = CONFIG.classTitle;
  }

  // ===== Многоисточниковая синхронизация времени =====
  async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function tryTimeSourceWorldTimeApi() {
    const started = Date.now();
    const res = await fetchWithTimeout(
      `https://worldtimeapi.org/api/timezone/${encodeURIComponent(TIMEZONE)}`,
      { cache: "no-store" },
      4000
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const serverMs = typeof data.unixtime === "number" ? data.unixtime * 1000 : Date.parse(data.datetime);
    if (!Number.isFinite(serverMs)) throw new Error("Invalid datetime");
    const rtt = Date.now() - started;
    return { offsetMs: serverMs + rtt / 2 - Date.now(), sourceName: "worldtimeapi" };
  }

  async function tryTimeSourceTimeApiIo() {
    const started = Date.now();
    const res = await fetchWithTimeout(
      `https://timeapi.io/api/time/current/zone?timeZone=${encodeURIComponent(TIMEZONE)}`,
      { cache: "no-store" },
      4500
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // timeapi.io отдаёт dateTime без смещения (локальное время Ташкента, UTC+5)
    if (typeof data.dateTime !== "string") throw new Error("Invalid dateTime");
    const isoWithOffset = /([Zz]|[+-]\d{2}:\d{2})$/.test(data.dateTime)
      ? data.dateTime
      : `${data.dateTime}+05:00`;
    const serverMs = Date.parse(isoWithOffset);
    if (!Number.isFinite(serverMs)) throw new Error("Invalid dateTime parse");
    const rtt = Date.now() - started;
    return { offsetMs: serverMs + rtt / 2 - Date.now(), sourceName: "timeapi.io" };
  }

  async function tryTimeSourceSameOriginHeader() {
    if (window.location.protocol !== "http:" && window.location.protocol !== "https:") {
      throw new Error("Non-HTTP origin");
    }
    const started = Date.now();
    const res = await fetchWithTimeout(`./manifest.webmanifest?_ts=${Date.now()}`, {
      method: "HEAD",
      cache: "no-store"
    }, 3500);
    const dateHeader = res.headers.get("Date");
    if (!dateHeader) throw new Error("No Date header");
    const serverMs = Date.parse(dateHeader);
    if (!Number.isFinite(serverMs)) throw new Error("Bad Date header");
    const rtt = Date.now() - started;
    return { offsetMs: serverMs + rtt / 2 - Date.now(), sourceName: "сервер сайта" };
  }

  function renderSyncIndicator() {
    el.syncDot.classList.remove("synced", "offline");
    if (timeSyncState === "synced") {
      el.syncDot.classList.add("synced");
    } else if (timeSyncState === "fallback") {
      el.syncDot.classList.add("offline");
    }
    el.syncStatus.textContent = timeSyncLabel;
  }

  async function syncTashkentTime() {
    const sources = [
      tryTimeSourceWorldTimeApi,
      tryTimeSourceTimeApiIo,
      tryTimeSourceSameOriginHeader
    ];

    for (const fetcher of sources) {
      try {
        const result = await fetcher();
        serverOffsetMs = result.offsetMs;
        timeSyncState = "synced";
        const diffSec = Math.round(serverOffsetMs / 1000);
        const sign = diffSec >= 0 ? "+" : "";
        timeSyncLabel = `Ташкент (${sign}${diffSec}с)`;
        el.syncIndicator.title = `Синхронизировано через ${result.sourceName}`;
        renderSyncIndicator();
        updateApp();
        return;
      } catch (_err) {
        // пробуем резервный источник
      }
    }

    // Честный fallback при недоступности всех сетевых источников
    serverOffsetMs = 0;
    timeSyncState = "fallback";
    timeSyncLabel = navigator.onLine ? "Часы устройства (API недоступен)" : "Часы устройства (офлайн)";
    el.syncIndicator.title = "Сетевая синхронизация не удалась — используется системное время устройства в поясе Asia/Tashkent";
    renderSyncIndicator();
    updateApp();
  }

  // ===== Рендер статуса, телеметрии и списка уроков =====
  function renderSourcePill() {
    if (dataSource === "remote") {
      el.dataSourcePill.hidden = false;
      el.dataSourcePill.textContent = "Общее расписание";
    } else if (dataSource === "local") {
      el.dataSourcePill.hidden = false;
      el.dataSourcePill.textContent = "Локальные правки";
    } else {
      el.dataSourcePill.hidden = true;
      el.dataSourcePill.textContent = "";
    }
  }

  function findBell(num) {
    return appData.bellSchedule.find((b) => b.num === num) || null;
  }

  function getDayBells(dayNum) {
    const lessons = appData.timetable[dayNum] || [];
    return lessons
      .map((lesson, index) => {
        const bell = findBell(lesson.num);
        if (!bell) return null;
        const startSec = parseTimeToSec(bell.start);
        const endSec = parseTimeToSec(bell.end);
        if (startSec < 0 || endSec <= startSec) return null;
        return {
          ...lesson,
          index,
          startSec,
          endSec,
          startStr: bell.start,
          endStr: bell.end
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.startSec - b.startSec);
  }

  function computeDayStatus(curDay, curSec) {
    if (curDay === 0 || curDay === 6) {
      const mondayLessons = getDayBells(1);
      const firstMon = mondayLessons[0];
      return {
        badgeClass: "off",
        badgeText: "Выходной",
        title: "Уроков сегодня нет",
        desc: "Отдых до понедельника",
        teleLessonLabel: "ДАЛЕЕ",
        teleLessonValue: firstMon ? firstMon.name : "Выходной",
        teleLessonSub: firstMon ? `Пн, 1-й урок в ${firstMon.startStr}` : "Нет уроков",
        teleTimerLabel: "СТАТУС",
        countdown: "—",
        teleTimerSub: "Учебная пауза",
        teleRoomLabel: "КАБИНЕТ",
        teleRoomValue: firstMon ? firstMon.room : "—",
        teleRoomSub: firstMon ? "В понедельник" : "—",
        activeLessonKey: "none"
      };
    }

    const dayBells = getDayBells(curDay);
    if (!dayBells.length) {
      return {
        badgeClass: "off",
        badgeText: "Свободно",
        title: "На сегодня уроков нет",
        desc: "Расписание на этот день пустое",
        teleLessonLabel: "УРОК",
        teleLessonValue: "Нет уроков",
        teleLessonSub: DAY_NAMES[curDay] || "",
        teleTimerLabel: "ОТСЧЁТ",
        countdown: "—",
        teleTimerSub: "Звонков нет",
        teleRoomLabel: "КАБИНЕТ",
        teleRoomValue: "—",
        teleRoomSub: "Свободный день",
        activeLessonKey: "none"
      };
    }

    const firstLesson = dayBells[0];
    const lastLesson = dayBells[dayBells.length - 1];

    if (curSec < firstLesson.startSec) {
      return {
        badgeClass: "break",
        badgeText: "Скоро звонок",
        title: `${firstLesson.num}-й: ${firstLesson.name}`,
        desc: `${firstLesson.room} · начало в ${firstLesson.startStr}`,
        teleLessonLabel: "ПЕРВЫЙ УРОК",
        teleLessonValue: firstLesson.name,
        teleLessonSub: `Урок №${firstLesson.num} · ${firstLesson.startStr}–${firstLesson.endStr}`,
        teleTimerLabel: "ДО ЗВОНКА",
        countdown: formatSec(firstLesson.startSec - curSec),
        teleTimerSub: `Начало в ${firstLesson.startStr}`,
        teleRoomLabel: "КАБИНЕТ",
        teleRoomValue: firstLesson.room,
        teleRoomSub: firstLesson.isReplacement ? "Замена" : "Первый урок",
        activeLessonKey: "none"
      };
    }

    if (curSec >= lastLesson.endSec) {
      const nextDay = curDay < 5 ? curDay + 1 : 1;
      const nextDayFirst = getDayBells(nextDay)[0];
      return {
        badgeClass: "off",
        badgeText: "Завершено",
        title: "Уроки закончились",
        desc: "Хорошего вечера!",
        teleLessonLabel: "ЗАВТРА / ДАЛЕЕ",
        teleLessonValue: nextDayFirst ? nextDayFirst.name : "Отдых",
        teleLessonSub: nextDayFirst ? `${DAY_NAMES[nextDay]} · ${nextDayFirst.startStr}` : "Свободно",
        teleTimerLabel: "СТАТУС",
        countdown: "Готово",
        teleTimerSub: `Окончено в ${lastLesson.endStr}`,
        teleRoomLabel: "КАБИНЕТ",
        teleRoomValue: nextDayFirst ? nextDayFirst.room : "—",
        teleRoomSub: nextDayFirst ? `${DAY_NAMES[nextDay]}, 1-й` : "—",
        activeLessonKey: "none"
      };
    }

    let currentLesson = null;
    let nextLesson = null;
    for (let i = 0; i < dayBells.length; i += 1) {
      const item = dayBells[i];
      if (curSec >= item.startSec && curSec < item.endSec) {
        currentLesson = item;
        nextLesson = dayBells[i + 1] || null;
        break;
      }
    }

    if (currentLesson) {
      const desc = nextLesson
        ? `${currentLesson.room} → След: ${nextLesson.name} (${nextLesson.room})`
        : `${currentLesson.room} · Последний урок дня`;
      return {
        badgeClass: "in-lesson",
        badgeText: "Идёт урок",
        title: `${currentLesson.num}. ${currentLesson.name}`,
        desc,
        teleLessonLabel: "ТЕКУЩИЙ УРОК",
        teleLessonValue: currentLesson.name,
        teleLessonSub: nextLesson ? `Далее: ${nextLesson.name}` : "Последний урок",
        teleTimerLabel: "ДО КОНЦА",
        countdown: formatSec(currentLesson.endSec - curSec),
        teleTimerSub: `Звонок в ${currentLesson.endStr}`,
        teleRoomLabel: "КАБИНЕТ",
        teleRoomValue: currentLesson.room,
        teleRoomSub: currentLesson.isReplacement
          ? "Замена"
          : `Урок №${currentLesson.num} (${currentLesson.startStr}–${currentLesson.endStr})`,
        activeLessonKey: `${curDay}:${currentLesson.index}:${currentLesson.num}`
      };
    }

    nextLesson = dayBells.find((item) => curSec < item.startSec) || null;
    if (nextLesson) {
      return {
        badgeClass: "break",
        badgeText: "Перемена",
        title: `След: ${nextLesson.name}`,
        desc: `${nextLesson.room} · звонок в ${nextLesson.startStr}`,
        teleLessonLabel: "СЛЕДУЮЩИЙ",
        teleLessonValue: nextLesson.name,
        teleLessonSub: `Урок №${nextLesson.num} · ${nextLesson.startStr}–${nextLesson.endStr}`,
        teleTimerLabel: "ДО ЗВОНКА",
        countdown: formatSec(nextLesson.startSec - curSec),
        teleTimerSub: `Перемена до ${nextLesson.startStr}`,
        teleRoomLabel: "КАБИНЕТ",
        teleRoomValue: nextLesson.room,
        teleRoomSub: nextLesson.isReplacement ? "Замена" : `К уроку №${nextLesson.num}`,
        activeLessonKey: "none"
      };
    }

    return {
      badgeClass: "off",
      badgeText: "Пауза",
      title: "Нет активного урока",
      desc: "",
      teleLessonLabel: "УРОК",
      teleLessonValue: "—",
      teleLessonSub: "",
      teleTimerLabel: "ОТСЧЁТ",
      countdown: "—",
      teleTimerSub: "",
      teleRoomLabel: "КАБИНЕТ",
      teleRoomValue: "—",
      teleRoomSub: "",
      activeLessonKey: "none"
    };
  }

  function renderDayButtons(curDay) {
    el.dayButtons.forEach((btn) => {
      const day = parseInt(btn.dataset.day, 10);
      btn.classList.toggle("active", day === selectedDay);
      btn.classList.toggle("today", day === curDay);
      btn.setAttribute("aria-pressed", day === selectedDay ? "true" : "false");
    });

    const isToday = curDay === selectedDay;
    el.selectedDayLabel.textContent = isToday
      ? `${DAY_NAMES[selectedDay]} · сегодня`
      : DAY_NAMES[selectedDay] || "Расписание";

    if (el.rootDayChip) {
      el.rootDayChip.textContent = DAY_NAMES[selectedDay] || "";
    }
  }

  function renderList(nowParts) {
    const parts = nowParts || getTashkentParts(getActualNow());
    renderDayButtons(parts.dayOfWeek);

    const dayNote = (appData.dayNotes && appData.dayNotes[selectedDay]) || "";
    if (dayNote) {
      el.dayNoteBanner.hidden = false;
      el.dayNoteText.textContent = dayNote;
    } else {
      el.dayNoteBanner.hidden = true;
      el.dayNoteText.textContent = "";
    }

    el.lessonsContainer.textContent = "";

    const lessons = appData.timetable[selectedDay] || [];
    if (!lessons.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "На этот день уроков пока нет.";
      el.lessonsContainer.appendChild(empty);
      lastRenderedHighlightKey = `${selectedDay}:empty`;
      return;
    }

    let currentKey = `${selectedDay}:none`;

    lessons.forEach((lesson, index) => {
      const bell = findBell(lesson.num) || { start: "--:--", end: "--:--" };
      const startSec = parseTimeToSec(bell.start);
      const endSec = parseTimeToSec(bell.end);
      const isCurrent =
        parts.dayOfWeek === selectedDay &&
        startSec >= 0 &&
        endSec > startSec &&
        parts.curSec >= startSec &&
        parts.curSec < endSec;

      if (isCurrent) {
        currentKey = `${selectedDay}:${index}:${lesson.num}`;
      }

      const item = document.createElement("article");
      item.className = "lesson-item";
      if (isCurrent) item.classList.add("current");
      if (lesson.isReplacement) item.classList.add("replacement");

      const left = document.createElement("div");
      left.className = "lesson-left";

      const numBox = document.createElement("div");
      numBox.className = "lesson-num";
      numBox.textContent = String(lesson.num);

      const info = document.createElement("div");
      info.className = "lesson-info";

      const titleRow = document.createElement("div");
      titleRow.className = "lesson-title-row";

      const nameEl = document.createElement("div");
      nameEl.className = "lesson-name";
      nameEl.textContent = lesson.name;
      titleRow.appendChild(nameEl);

      if (lesson.isReplacement) {
        const badge = document.createElement("span");
        badge.className = "replacement-badge";
        badge.textContent = "Замена";
        titleRow.appendChild(badge);
      }

      const subRow = document.createElement("div");
      subRow.className = "lesson-sub-row";

      const roomEl = document.createElement("div");
      roomEl.className = "lesson-room";
      roomEl.textContent = lesson.room;
      subRow.appendChild(roomEl);

      if (lesson.note) {
        const noteEl = document.createElement("div");
        noteEl.className = "lesson-note";
        noteEl.textContent = `· ${lesson.note}`;
        subRow.appendChild(noteEl);
      }

      info.appendChild(titleRow);
      info.appendChild(subRow);
      left.appendChild(numBox);
      left.appendChild(info);

      const timeEl = document.createElement("div");
      timeEl.className = "lesson-time";
      const startLine = document.createElement("div");
      startLine.textContent = bell.start;
      const endLine = document.createElement("div");
      endLine.textContent = bell.end;
      timeEl.appendChild(startLine);
      timeEl.appendChild(endLine);

      item.appendChild(left);
      item.appendChild(timeEl);
      el.lessonsContainer.appendChild(item);
    });

    lastRenderedHighlightKey = currentKey;
  }

  function updateApp() {
    const now = getActualNow();
    const parts = getTashkentParts(now);

    el.clock.textContent = RU_TIME_FMT.format(now);
    el.dateStr.textContent = RU_DATE_FMT.format(now);

    // Смена календарного дня в Asia/Tashkent (в том числе переход на выходной / понедельник)
    if (parts.dateKey !== lastTashkentDateKey) {
      lastTashkentDateKey = parts.dateKey;
      if (!userPickedDayManually) {
        selectedDay = getDefaultSelectedDay(parts.dayOfWeek);
      }
      renderList(parts);
      if (!el.rootPanel.hidden) {
        renderRootLessonsEditor();
      }
    }

    const status = computeDayStatus(parts.dayOfWeek, parts.curSec);

    el.statusBadge.className = `status-badge ${status.badgeClass}`;
    el.statusBadge.textContent = status.badgeText;
    el.statusTitle.textContent = status.title;
    el.statusDesc.textContent = status.desc;

    el.teleLessonLabel.textContent = status.teleLessonLabel;
    el.teleLessonValue.textContent = status.teleLessonValue;
    el.teleLessonSub.textContent = status.teleLessonSub;

    el.teleTimerLabel.textContent = status.teleTimerLabel;
    el.statusCountdown.textContent = status.countdown;
    el.teleTimerSub.textContent = status.teleTimerSub;

    el.teleRoomLabel.textContent = status.teleRoomLabel;
    el.teleRoomValue.textContent = status.teleRoomValue;
    el.teleRoomSub.textContent = status.teleRoomSub;

    renderSourcePill();

    // Автообновление подсветки .current при смене урока / перемене / выходном
    const expectedKey =
      parts.dayOfWeek === selectedDay && status.activeLessonKey !== "none"
        ? status.activeLessonKey
        : `${selectedDay}:none`;

    if (expectedKey !== lastRenderedHighlightKey) {
      renderList(parts);
    } else {
      renderDayButtons(parts.dayOfWeek);
    }
  }

  // ===== Переключение дней =====
  el.dayButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedDay = parseInt(btn.dataset.day, 10);
      userPickedDayManually = true;
      renderList();
      if (!el.rootPanel.hidden) {
        renderRootLessonsEditor();
      }
    });
  });

  // ===== Скрытый вход в рут-режим (5 кликов по заголовку или Ctrl+Shift+E) =====
  let tapTimestamps = [];

  function openPinModal() {
    if (!el.rootPanel.hidden) {
      el.rootPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    el.pinError.hidden = true;
    el.pinInput.value = "";
    el.pinModal.hidden = false;
    setTimeout(() => el.pinInput.focus(), 20);
  }

  function closePinModal() {
    el.pinModal.hidden = true;
    el.pinInput.value = "";
    el.pinError.hidden = true;
  }

  function openRootPanel() {
    el.rootPanel.hidden = false;
    renderRootLessonsEditor();
    renderRootBellsEditor();
    renderRemotePanelState();
    el.rootPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  el.titleBtn.addEventListener("click", () => {
    const now = Date.now();
    tapTimestamps = tapTimestamps.filter((t) => now - t < 3000);
    tapTimestamps.push(now);
    if (tapTimestamps.length >= 5) {
      tapTimestamps = [];
      openPinModal();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && (e.code === "KeyE" || e.key.toLowerCase() === "e")) {
      e.preventDefault();
      openPinModal();
    } else if (e.key === "Escape" && !el.pinModal.hidden) {
      closePinModal();
    }
  });

  el.pinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (el.pinInput.value.trim() === ROOT_PIN) {
      closePinModal();
      openRootPanel();
    } else {
      el.pinError.hidden = false;
      el.pinInput.select();
    }
  });

  el.pinCancelBtn.addEventListener("click", closePinModal);
  el.pinCancelX.addEventListener("click", closePinModal);
  el.pinModal.addEventListener("click", (e) => {
    if (e.target === el.pinModal) closePinModal();
  });

  // ===== Рут-режим: вкладки и тосты =====
  let toastTimer = null;
  function showToast(message, isError = false) {
    el.rootToast.textContent = message;
    el.rootToast.classList.toggle("error", isError);
    el.rootToast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.rootToast.hidden = true;
    }, 3600);
  }

  el.rootTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      el.rootTabs.forEach((t) => {
        const active = t.dataset.tab === target;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", active ? "true" : "false");
      });
      el.rootPanes.forEach((pane) => {
        pane.hidden = pane.dataset.pane !== target;
      });
      if (target === "bells") renderRootBellsEditor();
      if (target === "sync") renderRemotePanelState();
    });
  });

  el.closeRootBtn.addEventListener("click", () => {
    el.rootPanel.hidden = true;
  });

  // ===== Редактор уроков дня (без innerHTML, полная защита от XSS) =====
  let draftDayLessons = [];

  function readDraftLessonsFromDom() {
    const cards = Array.from(el.rootEditor.querySelectorAll(".root-lesson-card"));
    if (!cards.length) return [];
    return cards.map((card, idx) => {
      const numVal = parseInt(card.querySelector('[data-field="num"]').value, 10);
      const nameVal = card.querySelector('[data-field="name"]').value.trim();
      const roomVal = card.querySelector('[data-field="room"]').value.trim();
      const noteVal = card.querySelector('[data-field="note"]').value.trim();
      const replVal = card.querySelector('[data-field="replacement"]').checked;
      return {
        num: Math.max(1, Math.min(20, Number.isFinite(numVal) ? numVal : idx + 1)),
        name: nameVal || "—",
        room: roomVal || "—",
        note: noteVal,
        isReplacement: replVal
      };
    });
  }

  function paintDraftLessons() {
    el.rootEditor.textContent = "";

    draftDayLessons.forEach((lesson, idx) => {
      const card = document.createElement("div");
      card.className = "root-lesson-card";

      const row = document.createElement("div");
      row.className = "root-row";

      const numInput = document.createElement("input");
      numInput.type = "number";
      numInput.min = "1";
      numInput.max = "20";
      numInput.value = String(lesson.num);
      numInput.dataset.field = "num";
      numInput.setAttribute("aria-label", "Номер урока");

      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.value = lesson.name;
      nameInput.placeholder = "Предмет";
      nameInput.dataset.field = "name";

      const roomInput = document.createElement("input");
      roomInput.type = "text";
      roomInput.value = lesson.room;
      roomInput.placeholder = "Кабинет";
      roomInput.dataset.field = "room";

      const controls = document.createElement("div");
      controls.className = "root-row-controls";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn-mini";
      upBtn.textContent = "↑";
      upBtn.title = "Переместить выше";
      upBtn.disabled = idx === 0;
      upBtn.dataset.action = "up";
      upBtn.dataset.idx = String(idx);

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn-mini";
      downBtn.textContent = "↓";
      downBtn.title = "Переместить ниже";
      downBtn.disabled = idx === draftDayLessons.length - 1;
      downBtn.dataset.action = "down";
      downBtn.dataset.idx = String(idx);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-mini danger";
      delBtn.textContent = "✕";
      delBtn.title = "Удалить урок";
      delBtn.dataset.action = "del";
      delBtn.dataset.idx = String(idx);

      controls.append(upBtn, downBtn, delBtn);
      row.append(numInput, nameInput, roomInput, controls);

      const metaRow = document.createElement("div");
      metaRow.className = "root-row-meta";

      const noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.value = lesson.note || "";
      noteInput.placeholder = "Заметка / подгруппа / ДЗ (опционально)";
      noteInput.dataset.field = "note";

      const replLabel = document.createElement("label");
      replLabel.className = "check-pill";
      const replBox = document.createElement("input");
      replBox.type = "checkbox";
      replBox.checked = Boolean(lesson.isReplacement);
      replBox.dataset.field = "replacement";
      const replText = document.createElement("span");
      replText.textContent = "Замена";
      replLabel.append(replBox, replText);

      metaRow.append(noteInput, replLabel);
      card.append(row, metaRow);
      el.rootEditor.appendChild(card);
    });
  }

  function renderRootLessonsEditor() {
    el.rootDayChip.textContent = DAY_NAMES[selectedDay] || "";
    el.dayNoteInput.value = (appData.dayNotes && appData.dayNotes[selectedDay]) || "";
    draftDayLessons = deepClone(appData.timetable[selectedDay] || []);
    paintDraftLessons();
  }

  el.rootEditor.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const idx = Number(btn.dataset.idx);
    draftDayLessons = readDraftLessonsFromDom();

    if (action === "del") {
      draftDayLessons.splice(idx, 1);
    } else if (action === "up" && idx > 0) {
      [draftDayLessons[idx - 1], draftDayLessons[idx]] = [draftDayLessons[idx], draftDayLessons[idx - 1]];
    } else if (action === "down" && idx < draftDayLessons.length - 1) {
      [draftDayLessons[idx], draftDayLessons[idx + 1]] = [draftDayLessons[idx + 1], draftDayLessons[idx]];
    }
    paintDraftLessons();
  });

  el.addLessonBtn.addEventListener("click", () => {
    draftDayLessons = readDraftLessonsFromDom();
    const maxNum = draftDayLessons.reduce((acc, l) => Math.max(acc, l.num), 0);
    const nextNum = Math.min(appData.bellSchedule.length || 7, maxNum + 1);
    draftDayLessons.push({
      num: Math.max(1, nextNum),
      name: "Новый урок",
      room: "—",
      note: "",
      isReplacement: false
    });
    paintDraftLessons();
  });

  el.saveRootBtn.addEventListener("click", () => {
    const updatedLessons = sanitizeLessonsDay(readDraftLessonsFromDom());
    appData.timetable[selectedDay] = updatedLessons;
    appData.dayNotes[selectedDay] = el.dayNoteInput.value.trim().slice(0, 400);
    appData.updatedAt = new Date().toISOString();
    dataSource = "local";

    const ok = persistLocalData(appData);
    renderRootLessonsEditor();
    renderList();
    updateApp();
    showToast(ok ? `Сохранено локально (${DAY_NAMES[selectedDay]})` : "Не удалось записать в localStorage", !ok);
  });

  // ===== Редактор звонков =====
  let draftBells = [];

  function readDraftBellsFromDom() {
    const rows = Array.from(el.bellsEditor.querySelectorAll(".bell-row"));
    return rows.map((row, idx) => ({
      num: Math.max(1, Math.min(20, parseInt(row.querySelector('[data-field="num"]').value, 10) || idx + 1)),
      start: row.querySelector('[data-field="start"]').value,
      end: row.querySelector('[data-field="end"]').value
    }));
  }

  function paintDraftBells() {
    el.bellsEditor.textContent = "";
    draftBells.forEach((bell, idx) => {
      const row = document.createElement("div");
      row.className = "bell-row";

      const numInput = document.createElement("input");
      numInput.type = "number";
      numInput.min = "1";
      numInput.max = "20";
      numInput.value = String(bell.num);
      numInput.dataset.field = "num";
      numInput.setAttribute("aria-label", "Номер звонка");

      const startInput = document.createElement("input");
      startInput.type = "time";
      startInput.value = bell.start;
      startInput.dataset.field = "start";
      startInput.setAttribute("aria-label", "Начало урока");

      const endInput = document.createElement("input");
      endInput.type = "time";
      endInput.value = bell.end;
      endInput.dataset.field = "end";
      endInput.setAttribute("aria-label", "Конец урока");

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-mini danger";
      delBtn.textContent = "✕";
      delBtn.title = "Удалить звонок";
      delBtn.dataset.bellDel = String(idx);

      row.append(numInput, startInput, endInput, delBtn);
      el.bellsEditor.appendChild(row);
    });
  }

  function renderRootBellsEditor() {
    draftBells = deepClone(appData.bellSchedule);
    paintDraftBells();
  }

  el.bellsEditor.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-bell-del]");
    if (!btn) return;
    draftBells = readDraftBellsFromDom();
    draftBells.splice(Number(btn.dataset.bellDel), 1);
    paintDraftBells();
  });

  el.addBellBtn.addEventListener("click", () => {
    draftBells = readDraftBellsFromDom();
    const maxNum = draftBells.reduce((acc, b) => Math.max(acc, b.num), 0);
    draftBells.push({ num: maxNum + 1, start: "15:50", end: "16:30" });
    paintDraftBells();
  });

  el.saveBellsBtn.addEventListener("click", () => {
    const raw = readDraftBellsFromDom();
    const valid = raw.filter((b) => {
      const s = parseTimeToSec(b.start);
      const en = parseTimeToSec(b.end);
      return s >= 0 && en > s;
    });
    if (!valid.length) {
      showToast("Добавьте хотя бы один корректный звонок (конец позже начала)", true);
      return;
    }

    appData.bellSchedule = sanitizeBellSchedule(valid);
    appData.updatedAt = new Date().toISOString();
    dataSource = "local";
    persistLocalData(appData);
    renderRootBellsEditor();
    renderList();
    updateApp();
    showToast("Расписание звонков сохранено");
  });

  // ===== Экспорт / импорт JSON и сброс =====
  function getExportPayload() {
    return JSON.stringify(
      {
        schemaVersion: 2,
        updatedAt: appData.updatedAt || new Date().toISOString(),
        bellSchedule: appData.bellSchedule,
        timetable: appData.timetable,
        dayNotes: appData.dayNotes
      },
      null,
      2
    );
  }

  function applyImportedJsonString(rawText, sourceLabel = "JSON") {
    try {
      const parsed = JSON.parse(rawText);
      appData = sanitizeScheduleData(parsed);
      appData.updatedAt = parsed.updatedAt || new Date().toISOString();
      dataSource = "local";
      persistLocalData(appData);
      renderRootLessonsEditor();
      renderRootBellsEditor();
      renderList();
      updateApp();
      showToast(`Импортировано из ${sourceLabel}`);
    } catch (err) {
      showToast(`Ошибка чтения JSON: ${err.message}`, true);
    }
  }

  el.exportJsonBtn.addEventListener("click", () => {
    const json = getExportPayload();
    el.jsonTransferBox.value = json;
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "schedule-10a.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Файл schedule-10a.json скачан");
  });

  el.copyJsonBtn.addEventListener("click", async () => {
    const json = getExportPayload();
    el.jsonTransferBox.value = json;
    try {
      await navigator.clipboard.writeText(json);
      showToast("JSON скопирован в буфер — можно отправить в чат класса");
    } catch (_e) {
      el.jsonTransferBox.focus();
      el.jsonTransferBox.select();
      showToast("JSON вставлен в поле ниже — скопируйте вручную");
    }
  });

  el.importJsonBtn.addEventListener("click", () => {
    el.importJsonFile.value = "";
    el.importJsonFile.click();
  });

  el.importJsonFile.addEventListener("change", () => {
    const file = el.importJsonFile.files && el.importJsonFile.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => applyImportedJsonString(String(reader.result || ""), file.name);
    reader.onerror = () => showToast("Не удалось прочитать файл", true);
    reader.readAsText(file, "utf-8");
  });

  el.applyJsonTextBtn.addEventListener("click", () => {
    const text = el.jsonTransferBox.value.trim();
    if (!text) {
      showToast("Вставьте JSON в текстовое поле", true);
      return;
    }
    applyImportedJsonString(text, "текстового поля");
  });

  el.resetRootBtn.addEventListener("click", () => {
    if (!window.confirm("Сбросить расписание, звонки и заметки к значениям по умолчанию?")) return;
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch (_e) {
      // ignore
    }
    appData = sanitizeScheduleData(window.DEFAULT_DATA);
    dataSource = "default";
    renderRootLessonsEditor();
    renderRootBellsEditor();
    renderList();
    updateApp();
    showToast("Сброшено к стандартному расписанию");
  });

  // ===== Двухуровневое хранение: общее расписание (GitHub Raw / Gist / Cloudflare Worker / Supabase) =====
  function isRemoteReadConfigured() {
    if (REMOTE.provider === "gist") return Boolean(REMOTE.gistId);
    if (REMOTE.provider === "json" || REMOTE.provider === "supabase") return Boolean(REMOTE.readUrl);
    return false;
  }

  function isRemoteWriteConfigured() {
    if (REMOTE.provider === "gist") return Boolean(REMOTE.gistId);
    if (REMOTE.provider === "json" || REMOTE.provider === "supabase") return Boolean(REMOTE.writeUrl);
    return false;
  }

  function getSavedRemoteToken() {
    try {
      return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
    } catch (_e) {
      return "";
    }
  }

  function renderRemotePanelState() {
    el.remoteTokenInput.value = getSavedRemoteToken();
    const canRead = isRemoteReadConfigured();
    const canWrite = isRemoteWriteConfigured();

    if (!canRead && !canWrite) {
      el.remoteStatusText.textContent =
        "Удалённый источник не настроен (config.js → remote.provider = \"none\"). Сейчас всё сохраняется локально в localStorage; для обмена с классом используйте экспорт/импорт JSON.";
    } else {
      const target =
        REMOTE.provider === "gist"
          ? `GitHub Gist (${REMOTE.gistId} / ${REMOTE.gistFilename})`
          : REMOTE.readUrl || REMOTE.writeUrl;
      el.remoteStatusText.textContent = `Провайдер: ${REMOTE.provider} · ${target}. Чтение: ${canRead ? "да" : "нет"}, публикация: ${canWrite ? "да" : "нет"}.`;
    }

    el.pullRemoteBtn.disabled = !canRead;
    el.pushRemoteBtn.disabled = !canWrite;
  }

  el.saveTokenBtn.addEventListener("click", () => {
    try {
      const val = el.remoteTokenInput.value.trim();
      if (val) {
        localStorage.setItem(TOKEN_STORAGE_KEY, val);
        showToast("Токен сохранён локально в этом браузере");
      } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        showToast("Локальный токен удалён");
      }
    } catch (_e) {
      showToast("Не удалось сохранить токен", true);
    }
  });

  async function pullRemoteSchedule(silent = false) {
    if (!isRemoteReadConfigured()) {
      if (!silent) showToast("Удалённый источник не настроен в config.js", true);
      return false;
    }

    try {
      let rawPayload;
      if (REMOTE.provider === "gist") {
        const res = await fetchWithTimeout(
          `https://api.github.com/gists/${encodeURIComponent(REMOTE.gistId)}`,
          {
            cache: "no-store",
            headers: { Accept: "application/vnd.github+json", ...REMOTE.headers }
          },
          6000
        );
        if (!res.ok) throw new Error(`Gist HTTP ${res.status}`);
        const gist = await res.json();
        const fileObj = gist.files && gist.files[REMOTE.gistFilename];
        if (!fileObj || !fileObj.content) throw new Error(`Файл ${REMOTE.gistFilename} не найден в Gist`);
        rawPayload = JSON.parse(fileObj.content);
      } else {
        const sep = REMOTE.readUrl.includes("?") ? "&" : "?";
        const res = await fetchWithTimeout(
          `${REMOTE.readUrl}${sep}_ts=${Date.now()}`,
          { cache: "no-store", headers: { ...REMOTE.headers } },
          6000
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        // Supabase REST часто возвращает массив из 1 записи с полем data / payload
        if (Array.isArray(data) && data.length > 0) {
          rawPayload = data[0].data || data[0].payload || data[0];
        } else {
          rawPayload = data.data && data.data.timetable ? data.data : data;
        }
      }

      const incoming = sanitizeScheduleData(rawPayload);
      const localTs = Date.parse(appData.updatedAt || 0) || 0;
      const remoteTs = Date.parse(incoming.updatedAt || 0) || 0;

      // При тихой автозагрузке применяем, если удалённая версия свежее или локально был только дефолт
      if (!silent || dataSource !== "local" || remoteTs >= localTs) {
        appData = incoming;
        dataSource = "remote";
        persistLocalData(appData);
        renderList();
        updateApp();
        if (!el.rootPanel.hidden) {
          renderRootLessonsEditor();
          renderRootBellsEditor();
        }
      }

      if (!silent) showToast("Общее расписание загружено");
      return true;
    } catch (err) {
      if (!silent) showToast(`Ошибка загрузки: ${err.message}`, true);
      return false;
    }
  }

  async function pushRemoteSchedule() {
    if (!isRemoteWriteConfigured()) {
      showToast("Публикация не настроена в config.js — используйте экспорт JSON", true);
      return;
    }

    const token = el.remoteTokenInput.value.trim() || getSavedRemoteToken();
    const payloadJson = getExportPayload();

    try {
      if (REMOTE.provider === "gist") {
        if (!token) {
          showToast("Введите GitHub PAT с правом gist для публикации", true);
          return;
        }
        const res = await fetchWithTimeout(
          `https://api.github.com/gists/${encodeURIComponent(REMOTE.gistId)}`,
          {
            method: "PATCH",
            headers: {
              Accept: "application/vnd.github+json",
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
              ...REMOTE.headers
            },
            body: JSON.stringify({
              files: {
                [REMOTE.gistFilename]: { content: payloadJson }
              }
            })
          },
          8000
        );
        if (!res.ok) throw new Error(`Gist PATCH HTTP ${res.status}`);
      } else {
        const headers = {
          "Content-Type": "application/json",
          ...REMOTE.headers
        };
        if (token) {
          headers.Authorization = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
        }
        const body =
          REMOTE.provider === "supabase"
            ? JSON.stringify({ id: 1, data: JSON.parse(payloadJson), updated_at: new Date().toISOString() })
            : payloadJson;

        const res = await fetchWithTimeout(
          REMOTE.writeUrl,
          {
            method: REMOTE.writeMethod || "PUT",
            headers,
            body
          },
          8000
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      }

      dataSource = "remote";
      renderSourcePill();
      showToast("Опубликовано для всего класса");
    } catch (err) {
      showToast(`Не удалось опубликовать: ${err.message}`, true);
    }
  }

  el.pullRemoteBtn.addEventListener("click", () => pullRemoteSchedule(false));
  el.pushRemoteBtn.addEventListener("click", pushRemoteSchedule);

  // ===== Service Worker (PWA + офлайн) =====
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
        // не блокируем работу приложения, если SW недоступен
      });
    });
  }

  window.addEventListener("online", () => {
    syncTashkentTime();
    if (isRemoteReadConfigured()) pullRemoteSchedule(true);
  });

  window.addEventListener("offline", () => {
    if (timeSyncState !== "synced") {
      timeSyncLabel = "Часы устройства (офлайн)";
      renderSyncIndicator();
    }
  });

  // ===== Лёгкий параллакс фонового фото (только transform, без перерисовки) =====
  const spaceBgLayer = document.getElementById("spaceBgLayer");
  if (spaceBgLayer && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    let parallaxTicking = false;
    const applyParallax = () => {
      parallaxTicking = false;
      const shift = Math.max(-40, -window.scrollY * 0.05);
      spaceBgLayer.style.setProperty("--bg-shift", `${shift.toFixed(1)}px`);
    };
    window.addEventListener(
      "scroll",
      () => {
        if (!parallaxTicking) {
          parallaxTicking = true;
          requestAnimationFrame(applyParallax);
        }
      },
      { passive: true }
    );
  }

  // ===== Инициализация =====
  renderSyncIndicator();
  renderList();
  updateApp();

  syncTashkentTime();
  setInterval(syncTashkentTime, 15 * 60 * 1000);
  setInterval(updateApp, 1000);

  if (isRemoteReadConfigured()) {
    pullRemoteSchedule(true);
    if (REMOTE.pollIntervalMs > 0) {
      setInterval(() => pullRemoteSchedule(true), REMOTE.pollIntervalMs);
    }
  }
})();
