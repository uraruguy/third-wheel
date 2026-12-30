# Third Wheel

PWA, ki posluša pogovor za mizo, vskoči samo ko je koristno, pove 1–2 stavka z viri in utihne. Jezik: slovenščina in angleščina, tudi mešano.

Ime izdelka je **Third Wheel**. Ni logina. Ena seja v zavihku.

## Zaženi lokalno

```bash
git clone https://github.com/uraruguy/third-wheel.git
cd third-wheel
cp .env.example .env.local
```

V `.env.local` nastavi:

```
SONIOX_API_KEY=
OPENROUTER_API_KEY=
DEBUG_LOG_SECRET=
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
PAID_ROUTES_DISABLED=
```

Lokalno Redis ni obvezen. V produkciji je obvezen (tudi za `npm run build && npm start` in predoglede na Vercelu): brez njega plačljive poti vrnejo 503.

Ključa nikoli ne committaj. `.env.local` je v `.gitignore`.

```bash
npm install
npm run dev
```

Odpri [http://localhost:3500](http://localhost:3500). Dovoli mikrofon.

## Demo za mizo

1. Telefon ali laptop položi na mizo, zvočnik vklopljen, glasnost slišna vsem.
2. Pritisni **Start listening**.
3. Pogovarjajte se. Third Wheel ostane tiho, razen ko:
   - nekdo izreče očitno napačno preverljivo dejstvo,
   - iščete številko/ime in je očitno, da je ne veste,
   - rečete **hey third wheel**, **third wheel** ali **hej third wheel**.
4. Ko vskoči, slišite 1–2 stavka in na zaslonu kartice virov z **Read more**.
5. Naslednjih ~18 s lahko rečete **search for X instead** ali **poišči raje X** — prekine govor in poišče znova.

Echo zaščita: mikrofon z `echoCancellation`, med govorom se vhod zmanjša, lastni govor ne gre v odločitev.

## Ukazi

```bash
npm run lint
npm test
```

Testi: wake phrase, pragovi Jev, okna transkripta, parsiranje `NO_SPEAK`, anti-drift, debate, follow-up, omejitve plačljivih poti (ponudniki so nadomeščeni, noben test jih ne kliče).

## Omejitve

Poti `/api/soniox/temporary-key`, `/api/decide` in `/api/speak` kličejo plačljive ponudnike, zato:

- sprejmejo samo klic s strani same aplikacije (`Origin`, `Sec-Fetch-Site`), JSON in telo do 64 kB;
- štejejo klice na UTC dan, na obiskovalca (zgoščen IP) in za vse skupaj. Meje so v `lib/limits.ts`, števci v Upstash Redis, ker si strežniške instance ne delijo pomnilnika. Če Redis ne odgovori, pot zavrne klic;
- začasni ključ Soniox velja 60 s za en sam tok; tok za govor traja največ 2 minuti, za poslušanje največ 1 uro;
- `PAID_ROUTES_DISABLED=1` jih izklopi (na Vercelu je po spremembi potreben nov deploy).

Zgornja meja stroška je skupna dnevna meja, ob njej pa limit porabe pri obeh ponudnikih.

## Debug dogodki

`GET /api/debug/events` vrne zadnjih ~500 dogodkov (Upstash Redis, sicer pomnilnik). V produkciji branje in pisanje brez `DEBUG_LOG_SECRET` vrneta 401. Dogodki in logi ne vsebujejo izgovorjenega besedila, samo njegovo dolžino.

```bash
curl -H "Authorization: Bearer $DEBUG_LOG_SECRET" https://<app>/api/debug/events
# ali
curl "https://<app>/api/debug/events?secret=$DEBUG_LOG_SECRET"
```

## Stack

- Next.js App Router + TypeScript PWA
- Soniox STT `stt-rt-v5` in TTS `tts-rt-v2` (brskalnik, začasni ključi z backend-a)
- Jev `typesafe/jev-1.13` samo na strežniku
- Govor: `google/gemini-3.1-flash-lite` + `openrouter:web_search` (`max_uses: 2`)
