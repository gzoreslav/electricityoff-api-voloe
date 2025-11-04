import * as moment from "moment-timezone"

function makeIntervalByIndex(idx) {
  const startMinutes = idx * 30;
  const startH = Math.floor(startMinutes / 60);
  const startM = startMinutes % 60;
  const endMinutes = startMinutes + 30;
  const endH = Math.floor(endMinutes / 60);
  const endM = endMinutes % 60;
  const pad = n => (n < 10 ? "0" + n : "" + n);
  return { start: `${pad(startH)}:${pad(startM)}`, end: `${pad(endH)}:${pad(endM)}` };
}

function groupIntervals(intervals, meta) {
  const results = [];
  if (!intervals.length) return results;

  let date = meta.date + "";
  date = date.replace(/\./g, "-")

  if (/^\d{2}-\d{2}-\d{4}$/.test(date)) {
    const [day, month, year] = date.split("-");
    date = `${year}-${month}-${day}`;
  }

  let currentStart = intervals[0].start;
  let currentEnd = intervals[0].end;

  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i].start === currentEnd) {
      // без розриву — зливаємо
      currentEnd = intervals[i].end;
    } else {
      results.push({
        date: date,
        startTime: currentStart,
        endTime: currentEnd,
        provider: meta.provider,
        electricity: "off",
        queue: meta.queue,
      });
      currentStart = intervals[i].start;
      currentEnd = intervals[i].end;
    }
  }

  // додаємо останній
  results.push({
    date: date,
    startTime: currentStart,
    endTime: currentEnd,
    provider: meta.provider,
    electricity: "off",
    queue: meta.queue,
  });

  return results;
}

function parseDayTables($, table, date, provider) {
  const allEvents = [];
  let offset = 0; // чергуємо колонки

  for (let i = 0; i <= 11; i++) {
    const row = $(table).find("tbody tr")[2 + i];
    if (!row) continue;

    const queue = $(row).find("td").eq(1 + offset).text().trim();

    const meta = {
      date,
      provider,
      queue,
    };

    const intervals = [];

    $(row)
      .find("td")
      .each((j, el) => {
        const style = $(el).attr("style") || "";

        // колір відключення
        if (style.includes("background: #ff3333")) {
          // зсув через перші службові колонки
          const interval = makeIntervalByIndex(j - offset - 2);
          intervals.push(interval);
        }
      });

    const grouped = groupIntervals(intervals, meta);
    allEvents.push(...grouped);

    // міняємо зсув кожен рядок
    offset = offset === 0 ? 1 : 0;
  }

  return allEvents;
}

export const transform = ($) => {
  const target = $("h2").filter((i, el) => {
    return $(el).text().includes("Графіки погодинних відключень");
  });

  // 2️⃣ Find the first two <table> siblings that come after it
  const tables = target.nextAll("table").slice(0, 2);

  const today = moment.tz("Europe/Kiev").format('DD.MM.YYYY');
  const tomorrow = moment.tz("Europe/Kiev").add(1, 'day').format('DD.MM.YYYY');

  let todayEvents = []
  let tomorrowEvents = []

  let hasTodayData = false;
  let hasTomorrowData = false;

  if (tables[0]) {
    const firstRow = $(tables[0]).find("tr").eq(0);
    const tdText = firstRow.find("td").eq(3).text().trim().toLowerCase();

    if (tdText === today) {
      todayEvents = parseDayTables($, tables[0], today, "ZHYTOE");
      hasTodayData = true;
    }
  }

  if (tables[1]) {
    const firstRow = $(tables[1]).find("tr").eq(0);
    const tdText = firstRow.find("td").eq(3).text().trim().toLowerCase();

    if (tdText === tomorrow) {
      tomorrowEvents = parseDayTables($, tables[1], tomorrow, "ZHYTOE");
      hasTomorrowData = true;
    }
  }

  return {
    events: [...todayEvents, ...tomorrowEvents],
    hasTodayData,
    hasTomorrowData
  }
}

const addTodayEvents = ($, element) => {
  const date = moment.tz("Europe/Kiev").format('YYYY-MM-DD');
  return addEvents($, element, date)
}

const addTomorrowEvents = ($, element) => {
  const date = moment.tz("Europe/Kiev").add(1, 'day').format('YYYY-MM-DD');
  return addEvents($, element, date)
}

const queueMap = {
  [1]: "1",
  [2]: "2",
  [3]: "3",
  [4]: "4",
  [5]: "5",
  [6]: "6",
}

const addEvents = ($, element, date) => {
  let result = []

  element.forEach((element, index) => {
    if (index > 0) {
      element.children.forEach((el) => {
        const timeRange = $(el).text().split(' - ')

        if (timeRange.length === 2) {
          result.push({
            date,
            startTime: timeRange[0],
            endTime: timeRange[1],
            electricity: "off",
            provider: "RIVOE",
            queue: queueMap[index]
          })
        }
      })
    }
  })

  return result
}