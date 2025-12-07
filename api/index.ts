import express from 'express';
import axios from 'axios';
import * as moment from "moment-timezone"
const sharp = require('sharp');

process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';

const app = express();

app.get('/api/v1', (req, res) => res.send('ZaporizhzhiyaOff API Status: OK'));

const URL_TODAY = 'https://api-toe-poweron.inneti.net/api/options?option_key=pw_gpv_image_today';
const URL_TOMORROW = 'https://api-toe-poweron.inneti.net/api/options?option_key=pw_gpv_image_tomorrow';

const API_URL = "http://185.67.1.123:3000/provider";
const API_KEY = "Z+GhQhqDy6mlRHQJarLMchzCxphCyIfmPwt1188T4MU=";

const fetchHtml = async (targetUrl) => {
  const res = await axios({
    method: "POST",
    url: API_URL,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
    },
    data: {
      url: targetUrl,
      method: "GET",
    }
  });

  return res.data;
};

function classifyCellColor(r: number, g: number, b: number, tolerance = 40): "on" | "off" | "maybe" {
  const RED = { r: 218, g: 49, b: 49 };
  const YELLOW = { r: 255, g: 255, b: 0 };

  const isClose = (c: any, t: any) =>
    Math.abs(c.r - t.r) <= tolerance &&
    Math.abs(c.g - t.g) <= tolerance &&
    Math.abs(c.b - t.b) <= tolerance;

  if (isClose({ r, g, b }, RED)) return "off";
  if (isClose({ r, g, b }, YELLOW)) return "maybe";

  return "on";
}

type GpvState = "on" | "off" | "maybe";

interface ParseGpvOptions {
  rows: number;
  cols: number;
  offsetX?: number;
  offsetY?: number;
  width?: number;
  height?: number;
  colorTolerance?: number;
  debugOutputPath?: string; // <-- куди зберегти debug-картинку
}

export async function parseGpvImage(imagePath: string, options: ParseGpvOptions) {
  const {
    rows,
    cols,
    offsetX = 0,
    offsetY = 0,
    width,
    height,
    colorTolerance = 40,
    debugOutputPath,
  } = options;

  const res = await axios.get(imagePath, {
    responseType: "arraybuffer",
    headers: { "User-Agent": "Mozilla/5.0" },
  });

  const originalBuffer = Buffer.from(res.data);
  const img = sharp(originalBuffer);
  const metadata = await img.metadata();

  const imgW = metadata.width!;
  const imgH = metadata.height!;

  const gridWidth = width ?? (imgW - offsetX);
  const gridHeight = height ?? (imgH - offsetY);

  const cellWidth = gridWidth / cols;
  const cellHeight = gridHeight / rows;

  /*console.log("=== IMAGE INFO ===");
  console.log("imgW =", imgW, "imgH =", imgH);
  console.log("cellWidth =", cellWidth, "cellHeight =", cellHeight);
  console.log("gridWidth =", gridWidth, "gridHeight =", gridHeight);
  console.log("offsetX =", offsetX, "offsetY =", offsetY);*/

  const result: GpvState[][] = [];
  const debugRects: { x: number; y: number; w: number; h: number; state: GpvState }[] = [];

  for (let row = 0; row < rows; row++) {
    const rowData: GpvState[] = [];

    for (let col = 0; col < cols; col++) {
      const x = Math.round(offsetX + col * cellWidth + cellWidth / 4);
      const y = Math.round(offsetY + row * cellHeight + cellHeight / 4);

      // на всяк випадок: щоб не вилізти за межі картинки
      if (x < 0 || y < 0 || x >= imgW || y >= imgH) {
        rowData.push("on");
        continue;
      }

      const cellBuffer = await img
        .clone()
        .extract({ left: Math.floor(x + cellWidth / 2 - 2), top: Math.floor(y + cellHeight / 2 - 2), width: 4, height: 4 })
        .removeAlpha()
        .raw()
        .toBuffer();

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      const pixelCount = cellBuffer.length / 3;

      for (let i = 0; i < cellBuffer.length; i += 3) {
        sumR += cellBuffer[i];
        sumG += cellBuffer[i + 1];
        sumB += cellBuffer[i + 2];
      }

      const avgR = Math.round(sumR / pixelCount);
      const avgG = Math.round(sumG / pixelCount);
      const avgB = Math.round(sumB / pixelCount);

      //console.log("avgRGB:", row, col, avgR, avgG, avgB);

      const state = classifyCellColor(avgR, avgG, avgB, colorTolerance);
      rowData.push(state);

      // зберігаємо дані для debug-оверлею
      debugRects.push({ x: Math.floor(x + cellWidth / 2 - 2), y: Math.floor(y + cellHeight / 2 - 2), w: 4, h: 4, state });
    }

    result.push(rowData);
  }

  // 🔍 DEBUG: зробити копію картинки з підсвіченими зонами вибірки
  if (debugOutputPath) {
    const svgOverlay = buildDebugOverlaySvg(imgW, imgH, debugRects);
    await sharp(originalBuffer)
      .composite([{ input: svgOverlay, blend: "over" }])
      .png()
      .toFile(debugOutputPath);

    console.log("Debug image saved to:", debugOutputPath);
  }

  return result;
}

function buildDebugOverlaySvg(
  imgW: number,
  imgH: number,
  rects: { x: number; y: number; w: number; h: number; state: GpvState }[]
): Buffer {
  const rectsSvg = rects
    .map(({ x, y, w, h, state }) => {
      let fill = "#00ff00"; // on → зелений
      if (state === "off") fill = "#ff0000";     // off → червоний
      if (state === "maybe") fill = "#ffff00";  // maybe → жовтий

      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" fill-opacity="0.35" stroke="#0000FF" stroke-width="1" />`;
    })
    .join("\n");

  const svg = `
    <svg
      width="${imgW}"
      height="${imgH}"
      viewBox="0 0 ${imgW} ${imgH}"
      xmlns="http://www.w3.org/2000/svg"
    >
      ${rectsSvg}
    </svg>
  `;

  return Buffer.from(svg);
}

export function convertGpvToOutages(dateStr, matrix, provider) {
  const result = [];
  const rows = matrix.length;
  const cols = matrix[0].length; // має бути 48

  for (let rowIndex = 0; rowIndex < rows; rowIndex++) {
    const line = matrix[rowIndex];

    // Визначаємо чергу:
    // 0 → 1.1, 1 → 1.2, 2 → 2.1, 3 → 2.2 ... 10 → 6.1, 11 → 6.2
    const queueMajor = Math.floor(rowIndex / 2) + 1;
    const queueMinor = (rowIndex % 2) + 1;
    const queue = `${queueMajor}.${queueMinor}`;

    let currentState = null;
    let startIndex = null;

    for (let col = 0; col < cols; col++) {
      const state = line[col]; // 'on' | 'off' | 'maybe'

      if (state === "on") {
        // закрити інтервал якщо він був
        if (currentState !== null) {
          result.push({
            date: dateStr,
            startTime: toTime(startIndex),
            endTime: toTime(col),
            provider,
            electricity: currentState,
            queue
          });
          currentState = null;
          startIndex = null;
        }
        continue;
      }

      // якщо почався новий інтервал
      if (currentState === null) {
        currentState = state;
        startIndex = col;
      }
      // якщо стан змінився → закриваємо попередній і починаємо новий
      else if (currentState !== state) {
        result.push({
          date: dateStr,
          startTime: toTime(startIndex),
          endTime: toTime(col),
          provider,
          electricity: currentState,
          queue
        });

        currentState = state;
        startIndex = col;
      }
    }

    // якщо інтервал триває до кінця доби
    if (currentState !== null) {
      result.push({
        date: dateStr,
        startTime: toTime(startIndex),
        endTime: toTime(cols),
        provider,
        electricity: currentState,
        queue
      });
    }
  }

  return result;
}

/**
 * Перетворює індекс слота (0..48) у строку часу "HH:MM".
 * Кожний слот = 30 хв
 */
function toTime(slotIndex) {
  const totalMinutes = slotIndex * 30;
  const hh = Math.floor(totalMinutes / 60).toString().padStart(2, "0");
  const mm = (totalMinutes % 60).toString().padStart(2, "0");
  return `${hh}:${mm}`;
}

app.get('/api/v1/off', async (req, res) => {
  try {
    const todaySchema = await fetchHtml(URL_TODAY);
    const tomorrowSchema = await fetchHtml(URL_TOMORROW);

    const todayMembersSchema = todaySchema?.['hydra:member'] || []
    const tomorrowMembersSchema = tomorrowSchema?.['hydra:member'] || []

    let todayImageUrl = todayMembersSchema.find(item => item.option_key ===  'pw_gpv_image_today')?.value || ''
    let tomorrowImageUrl = tomorrowMembersSchema.find(item => item.option_key ===  'pw_gpv_image_tomorrow')?.value || ''

    todayImageUrl = todayImageUrl ? `https://api-toe-poweron.inneti.net${todayImageUrl}` : todayImageUrl
    tomorrowImageUrl = tomorrowImageUrl ? `https://api-toe-poweron.inneti.net${tomorrowImageUrl}` : tomorrowImageUrl

    const today = moment.tz("Europe/Kiev").format("YYYY-MM-DD");
    const tomorrow = moment.tz("Europe/Kiev").add(1, "day").format("YYYY-MM-DD");

    let todayEvents = []
    let tomorrowEvents = []

    if (todayImageUrl) {
      const matrix = await parseGpvImage(todayImageUrl, {
        rows: 12,
        cols: 48,
        offsetX: 195,
        offsetY: 119,
        width: 1800,
        height: 387,
        //debugOutputPath: "gpv-debug-today.png"
      })
      todayEvents = convertGpvToOutages(today, matrix, "TOE")
    }

    if (tomorrowImageUrl) {
      const matrix = await parseGpvImage(tomorrowImageUrl, {
        rows: 12,
        cols: 48,
        offsetX: 195,
        offsetY: 119,
        width: 1800,
        height: 387,
        //debugOutputPath: "gpv-debug-tomorrow.png"
      })
      tomorrowEvents = convertGpvToOutages(tomorrow, matrix, "TOE")
    }

    res.send({
      events: [...todayEvents, ...tomorrowEvents],
      hasTodayData: !!todayImageUrl,
      hasTomorrowData: !!tomorrowImageUrl,
      serverTime: moment.tz('Europe/Kiev').format('DD-MM-YYYY HH:mm')
    });

  } catch (e) {
    res.status(500).send({ error: e.message });
  }
});

app.listen(process.env.PORT || 3010, () => console.log(`Server is ready`));

module.exports = app;