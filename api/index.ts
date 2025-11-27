import express from 'express';
import axios from 'axios';
import { transform } from '../transform';
import * as moment from 'moment';
import * as cheerio from 'cheerio';

process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';

const app = express();

app.get('/api/v1', (req, res) => res.send('ZaporizhzhiyaOff API Status: OK'));

const URL = 'https://www.zoe.com.ua/%d0%b3%d1%80%d0%b0%d1%84%d1%96%d0%ba%d0%b8-%d0%bf%d0%be%d0%b3%d0%be%d0%b4%d0%b8%d0%bd%d0%bd%d0%b8%d1%85-%d1%81%d1%82%d0%b0%d0%b1%d1%96%d0%bb%d1%96%d0%b7%d0%b0%d1%86%d1%96%d0%b9%d0%bd%d0%b8%d1%85/';

const API_URL = "http://194.1.182.138/provider";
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

app.get('/api/v1/off', async (req, res) => {
  try {
    const html = await fetchHtml(URL);   // ← тут приходить HTML (string)
    const $ = cheerio.load(html);

    const firstArticle = $('article').first();

    res.send({
      ...transform(firstArticle),
      serverTime: moment.tz('Europe/Kiev').format('DD-MM-YYYY HH:mm')
    });

  } catch (e) {
    res.status(500).send({ error: e.message });
  }
});

app.listen(process.env.PORT || 3010, () => console.log(`Server is ready`));

module.exports = app;