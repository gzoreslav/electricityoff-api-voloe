import express from 'express';
import axios from 'axios';
import * as moment from "moment-timezone"
import * as fs from 'fs/promises';
const sharp = require('sharp');

process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';

const app = express();

app.get('/api/v1', (req, res) => res.send('VolynOff API Status: OK'));

const URL_TODAY = 'https://api-voe-poweron.inneti.net/api/options?option_key=pw_gpv_image_today';
const URL_TOMORROW = 'https://api-voe-poweron.inneti.net/api/options?option_key=pw_gpv_image_tomorrow';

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

export type ParseVolynGpvOptions = {
  // скільки рядків/колонок в одній половині (00-12 або 12-24)
  rows?: number; // default 12
  colsHalf?: number; // default 24

  // tolerances
  colorTolerance?: number; // default 45

  // debug
  debugOutputPath?: string;
};

const DARK = { r: 68, g: 111, b: 155 };   // "Відсутнє електропостачання"
const LIGHT = { r: 184, g: 200, b: 216 }; // "Наявне електропостачання"

function dist(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function classifyCellColor(r: number, g: number, b: number, tol: number): GpvState {
  const dDark = dist({ r, g, b }, DARK);
  const dLight = dist({ r, g, b }, LIGHT);

  // ближче до темного — "off"
  if (dDark < dLight && dDark <= tol) return "off";
  if (dLight <= tol) return "on";

  // fallback: темніший -> off
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma < 140 ? "off" : "on";
}

async function loadImageBuffer(imagePathOrUrl: string): Promise<Buffer> {
  if (/^https?:\/\//i.test(imagePathOrUrl)) {
    const res = await axios.get(imagePathOrUrl, {
      responseType: "arraybuffer",
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    return Buffer.from(res.data);
  }
  return Buffer.from(await fs.readFile(imagePathOrUrl) as any);
}

function buildDebugOverlaySvg(
  imgW: number,
  imgH: number,
  rects: { x: number; y: number; w: number; h: number; state: GpvState }[]
) {
  const boxes = rects
    .map((r) => {
      const color = r.state === "off" ? "rgba(255,0,0,0.7)" : "rgba(0,255,0,0.5)";
      return `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${color}" />`;
    })
    .join("\n");

  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="${imgW}" height="${imgH}">
    ${boxes}
  </svg>`;
  return Buffer.from(svg);
}

/**
 * Парсить Volyn-style ГПВ:
 * - верхня половина 00:00–12:00 (12×24)
 * - нижня половина 12:00–24:00 (12×24)
 * Повертає 12×48 (склеєно по колонках)
 */
export async function parseVolynGpvImage(
  imagePathOrUrl: string,
  options: ParseVolynGpvOptions = {}
): Promise<GpvState[][]> {
  const rows = options.rows ?? 12;
  const colsHalf = options.colsHalf ?? 24;
  const tol = options.colorTolerance ?? 45;

  const originalBuffer = await loadImageBuffer(imagePathOrUrl);
  const img = sharp(originalBuffer);
  const meta = await img.metadata();

  const imgW = meta.width!;
  const imgH = meta.height!;

  /**
   * Координати під цю верстку (у відсотках):
   * - X: сітка часу починається після 2 лівих колонок (черга/підчерга)
   * - Y: два блоки: верхній (00-12), нижній (12-24)
   *
   * Якщо треба — підкручується 2-3% і все.
   */
  const GRID_X0 = Math.round(imgW * 0.11);   // старт часових колонок
  const GRID_X1 = Math.round(imgW * 0.985);  // кінець часових колонок

  const TOP_Y0 = Math.round(imgH * 0.185);   // верхня таблиця, початок data-area
  const TOP_Y1 = Math.round(imgH * 0.5);   // верхня таблиця, кінець data-area

  const BOT_Y0 = Math.round(imgH * 0.585);   // нижня таблиця, початок data-area
  const BOT_Y1 = Math.round(imgH * 0.905);   // нижня таблиця, кінець data-area

  const cellW = (GRID_X1 - GRID_X0) / colsHalf;
  const cellHTop = (TOP_Y1 - TOP_Y0) / rows;
  const cellHBot = (BOT_Y1 - BOT_Y0) / rows;

  const debugRects: { x: number; y: number; w: number; h: number; state: GpvState }[] = [];

  async function sampleCellState(
    cx: number,
    cy: number
  ): Promise<{ state: GpvState; rect: { x: number; y: number; w: number; h: number } }> {
    // беремо маленький патч 6×6 в центрі клітинки
    const patch = { left: Math.max(0, Math.floor(cx - 3)), top: Math.max(0, Math.floor(cy - 3)), width: 6, height: 6 };

    const buf = await img
      .clone()
      .extract(patch)
      .removeAlpha()
      .raw()
      .toBuffer();

    let sumR = 0, sumG = 0, sumB = 0;
    for (let i = 0; i < buf.length; i += 3) {
      sumR += buf[i];
      sumG += buf[i + 1];
      sumB += buf[i + 2];
    }
    const n = buf.length / 3;
    const r = Math.round(sumR / n);
    const g = Math.round(sumG / n);
    const b = Math.round(sumB / n);

    const state = classifyCellColor(r, g, b, tol);
    return { state, rect: { x: patch.left, y: patch.top, w: patch.width, h: patch.height } };
  }

  const result: GpvState[][] = Array.from({ length: rows }, () => Array(colsHalf * 2).fill("on"));

  // 00:00–12:00
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < colsHalf; c++) {
      const cx = GRID_X0 + (c + 0.5) * cellW;
      const cy = TOP_Y0 + (r + 0.5) * cellHTop;

      const { state, rect } = await sampleCellState(cx, cy);
      result[r][c] = state;
      debugRects.push({ ...rect, state });
    }
  }

  // 12:00–24:00
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < colsHalf; c++) {
      const cx = GRID_X0 + (c + 0.5) * cellW;
      const cy = BOT_Y0 + (r + 0.5) * cellHBot;

      const { state, rect } = await sampleCellState(cx, cy);
      result[r][colsHalf + c] = state;
      debugRects.push({ ...rect, state });
    }
  }

  if (options.debugOutputPath) {
    const overlay = buildDebugOverlaySvg(imgW, imgH, debugRects);
    await sharp(originalBuffer)
      .composite([{ input: overlay, blend: "over" }])
      .png()
      .toFile(options.debugOutputPath);
    console.log("Debug image saved to:", options.debugOutputPath);
  }

  return result;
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

    todayImageUrl = todayImageUrl ? `https://api-voe-poweron.inneti.net${todayImageUrl}` : todayImageUrl
    tomorrowImageUrl = tomorrowImageUrl ? `https://api-voe-poweron.inneti.net${tomorrowImageUrl}` : tomorrowImageUrl

    const today = moment.tz("Europe/Kiev").format("YYYY-MM-DD");
    const tomorrow = moment.tz("Europe/Kiev").add(1, "day").format("YYYY-MM-DD");

    let todayEvents = []
    let tomorrowEvents = []

    if (todayImageUrl) {
      const matrix = await parseVolynGpvImage(todayImageUrl/*, {debugOutputPath: "gpv-debug-today.png"}*/)
      todayEvents = convertGpvToOutages(today, matrix, "VOLOE")
    }

    if (tomorrowImageUrl) {
      const matrix = await parseVolynGpvImage(tomorrowImageUrl/*, {debugOutputPath: "gpv-debug-tomorrow.png"}*/)
      tomorrowEvents = convertGpvToOutages(tomorrow, matrix, "VOLOE")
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