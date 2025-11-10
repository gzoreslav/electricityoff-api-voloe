import * as moment from "moment-timezone"
import * as cheerio from 'cheerio';

export function extractOutageRows(html, dateStr) {
  const $ = cheerio.load(html);

  // беремо саме HTML тіла, щоб зберегти <br>
  const bodyHtml = $("body").html() || "";

  // 1) розрізаємо HTML на “рядки” по <br> і </p>
  const lines = bodyHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    // прибираємо всі інші теги
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  // нормалізуємо дату для пошуку
  const dateLower = dateStr.toLowerCase();

  // 2) шукаємо рядок, де є наша дата і згадка про ГПВ
  const startIndex = lines.findIndex((line) => {
    const norm = line
      .replace(/[“”«»]/g, '"')
      .replace(/\s+/g, " ")
      .toLowerCase();
    return (
      norm.includes(dateLower) &&
      (norm.includes("гпв") ||
        norm.includes("графік") ||
        norm.includes("відключ") ||
        norm.includes("укренерго"))
    );
  });

  if (startIndex === -1) {
    return [];
  }

  const result = [];
  let started = false;

  // 3) йдемо по наступних рядках після дати і збираємо ті, що починаються з 1.1: ... 6.2:
  for (let i = startIndex + 1; i < lines.length; i++) {
    const line = lines[i];

    // рядок черги?
    const m = line.match(/^([1-6]\.[12]):\s*(.+)$/);
    if (m) {
      started = true;
      // нормалізуємо різні тире
      const cleaned = line.replace(/\s*[–—-]\s*/g, " – ").trim();
      result.push(cleaned);

      // якщо це 6.2 — можна зупинятись
      if (cleaned.startsWith("6.2:")) {
        break;
      }
      continue;
    }

    // якщо ми вже почали збирати черги, а рядок більше не підходить — стоп
    if (started) {
      break;
    }
    // якщо ще не почали — це можуть бути службові рядки типу
    // "Години відсутності..." — їх пропускаємо
  }

  return result;
}

function parseOutageRows(rows, date, provider) {
  const result = [];

  for (const row of rows) {
    // приклад рядка: "1.1: 07:00 – 10:30, 14:00 – 21:00"
    const [queuePart, timesPart] = row.split(/:(.+)/).map(s => s.trim());

    console.log(queuePart, timesPart);

    if (!queuePart || !timesPart) continue;

    // розбиваємо інтервали по комі або крапці з комою
    const intervals = timesPart.split(/[;,]/).map(t => t.trim()).filter(Boolean);

    for (const interval of intervals) {
      // розділяємо "07:00 – 10:30"
      const [start, end] = interval.split("–").map(s => s.trim());
      if (start && end) {
        result.push({
          date,
          startTime: start,
          endTime: end,
          provider,
          electricity: "off",
          queue: queuePart
        });
      }
    }
  }

  return result;
}

export const transform = ($) => {
  const today = moment.tz("Europe/Kiev").format('YYYY-MM-DD');
  const tomorrow = moment.tz("Europe/Kiev").add(1, 'day').format('YYYY-MM-DD');

  moment.locale("uk");

  const todayS = moment.tz("Europe/Kiev").format('D MMMM');
  const tomorrowS = moment.tz("Europe/Kiev").add(1, 'day').format('D MMMM');

  const todayRows = extractOutageRows($.html(), todayS)
  const tomorrowRows = extractOutageRows($.html(),tomorrowS)

  const todayEvents = parseOutageRows(todayRows, today, "ZAPOE");
  const tomorrowEvents = parseOutageRows(tomorrowRows, tomorrow, "ZAPOE");

  return {
    events: [...todayEvents, ...tomorrowEvents],
    hasTodayData: todayRows.length > 0,
    hasTomorrowData: tomorrowRows.length > 0,
  }
}
