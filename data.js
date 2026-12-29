/**
 * Стартовые данные: расписание звонков и уроков 10 «А» Инж.
 * Используются как дефолт при первом запуске и при сбросе в рут-режиме.
 */
window.DEFAULT_DATA = {
  schemaVersion: 2,
  updatedAt: "2026-09-01T00:00:00+05:00",
  bellSchedule: [
    { num: 1, start: "09:15", end: "09:55" },
    { num: 2, start: "10:10", end: "10:50" },
    { num: 3, start: "11:05", end: "11:45" },
    { num: 4, start: "12:00", end: "12:40" },
    { num: 5, start: "13:05", end: "13:45" },
    { num: 6, start: "14:10", end: "14:50" },
    { num: 7, start: "15:00", end: "15:40" }
  ],
  timetable: {
    1: [
      { num: 1, name: "История", room: "к.101(кинозал)", note: "", isReplacement: false },
      { num: 2, name: "ИВТ", room: "IT A", note: "", isReplacement: false },
      { num: 3, name: "ШУ", room: "Конф.зал", note: "", isReplacement: false },
      { num: 4, name: "Математика", room: "к.404", note: "", isReplacement: false },
      { num: 5, name: "Математика", room: "к.404", note: "", isReplacement: false },
      { num: 6, name: "Проектная деят.", room: "IThub", note: "", isReplacement: false }
    ],
    2: [
      { num: 1, name: "Физика", room: "к.203", note: "", isReplacement: false },
      { num: 2, name: "Физика", room: "к.203", note: "", isReplacement: false },
      { num: 3, name: "Английский яз.", room: "к.108", note: "", isReplacement: false },
      { num: 4, name: "Узбекский яз.", room: "Конф.зал", note: "", isReplacement: false },
      { num: 5, name: "Математика", room: "к.404", note: "", isReplacement: false },
      { num: 6, name: "Русский яз. / Лит.", room: "к.104", note: "", isReplacement: false }
    ],
    3: [
      { num: 1, name: "Узбекский яз.", room: "Конф.зал", note: "", isReplacement: false },
      { num: 2, name: "Математика", room: "к.404", note: "", isReplacement: false },
      { num: 3, name: "ИВТ", room: "IT A", note: "", isReplacement: false },
      { num: 4, name: "ИВТ", room: "IT A", note: "", isReplacement: false },
      { num: 5, name: "Русский яз. / Лит.", room: "к.104", note: "", isReplacement: false },
      { num: 6, name: "Английский яз.", room: "к.108", note: "", isReplacement: false }
    ],
    4: [
      { num: 1, name: "Математика", room: "к.404", note: "", isReplacement: false },
      { num: 2, name: "Физкультура", room: "Спортзал", note: "", isReplacement: false },
      { num: 3, name: "Ораторское иск.", room: "Театр.студ.", note: "", isReplacement: false },
      { num: 4, name: "Русский яз. / Лит.", room: "к.104", note: "", isReplacement: false },
      { num: 5, name: "Математика", room: "к.404", note: "", isReplacement: false },
      { num: 6, name: "Проектная деят.", room: "IThub", note: "", isReplacement: false },
      { num: 7, name: "Английский яз.", room: "к.108", note: "", isReplacement: false }
    ],
    5: [
      { num: 1, name: "Английский яз.", room: "к.108", note: "", isReplacement: false },
      { num: 2, name: "Узбекский яз.", room: "Конф.зал", note: "", isReplacement: false },
      { num: 3, name: "Физика", room: "к.203", note: "", isReplacement: false },
      { num: 4, name: "Физика", room: "к.203", note: "", isReplacement: false },
      { num: 5, name: "История", room: "к.101(кинозал)", note: "", isReplacement: false },
      { num: 6, name: "НДП", room: "к.303", note: "", isReplacement: false }
    ]
  },
  // Короткие заметки / ДЗ на каждый день недели (Пн–Пт)
  dayNotes: {
    1: "",
    2: "",
    3: "",
    4: "",
    5: ""
  }
};
