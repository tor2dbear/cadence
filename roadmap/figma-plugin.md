---
title: Cadence som Figma-plugin
status: now
tags: [figma, export]
updated: 2026-12-05
order: 10
---

## Mål
Ta Cadence-systemet in i Figma, där designerna faktiskt sätter motion, och föra med
opinion-lagret dit. Skriva tokens ska vara en bisak. Det viktiga är att kunna
**läsa och betygsätta** de motion-variabler som redan finns i en fil.

## Varför nu
Figmas plugin-API har sedan sommaren/hösten 2026 det som behövs:
- **Motion i Plugin API** (Update 127, juni 2026, beta): läsa och uppdatera
  animation styles, timelines och keyframes.
- **EASING- och TIMING-variabler** (Update 133, aug 2026): easing som
  `MotionEasing`, timing som sekunder.
- **Egna animation styles** (Update 140, sep 2026): skapa, redigera och applicera
  återanvändbara stilar.
- Springs stöds direkt (`CUSTOM_SPRING`, `figma.motion.physicalSpringToNormalized`).

## Mappning Cadence → Figma
| Cadence | Figma |
| --- | --- |
| Primitives: duration-stegen | TIMING-variabler i en `motion/primitives`-kollektion |
| Primitives: easings (cubic + spring) | EASING-variabler i samma kollektion |
| Intents (`enter`, `exit`, …) | Semantiska variabler som **alias** primitives (samma by-reference som CSS-exporten) |
| Motion modes (productive/expressive/reduced) | Variabel-modes |
| Distance-skalan | FLOAT-variabler |
| Intents som "paket" | Egna animation styles (`motion/enter`, …) |
| Stagger, property | Ingen variabeltyp. Plugin-data (`setPluginData`) eller variabelns beskrivning |
| System read | `system-read.js` körs oförändrad (ren, DOM-fri) |

## Positionering
Kinetik (sep 2026) genererar redan duration/easing-variabler och exporterar
JSON/CSS, så att bara skriva tokens är inte unikt. Cadences kil är **kritiken**: peka
pluginet mot en fil, få verdict + rankade findings + Apply direkt på Figma-variablerna.
Det är "Read another palette" fast i Figma.

## Scope v1 (smalt)
1. **Läs → kritik**: hitta TIMING/EASING-variabler i filen, mappa dem till
   Cadence-modellen och kör `systemRead`. Visa verdict och findings i plugin-UI:t.
2. **Skriv**: importera en `<name>.cadence.json` eller en delningslänk (URL-hash)
   och skriv primitives-, intents- och modes-kollektionerna. Uppdatera befintliga
   variabler i stället för att skapa dubbletter (matcha på namn).
3. **Apply**: de findings som har en fix kan skrivas tillbaka till variablerna.

Editorn (benchen, bézier-editorn) ligger kvar på webben i v1. Pluginet är läs/skriv
plus kritik, inte en andra editor.

## Arkitektur
- Egen mapp `figma-plugin/` med `manifest.json`, `code.js` (main thread) och `ui.html`.
  Webbappen påverkas inte, så tesen "one static page, no runtime" gäller fortfarande
  för sajten.
- Dela `system-read.js` som den är. Modell/resolve-logiken behöver brytas ut ur
  `cadence.js` till en DOM-fri modul. Samma utbrytning som
  [opinion-layer-service](opinion-layer-service.md) behöver, så gör den en gång.
- Inga externa anrop vid körning (`networkAccess: none`), i linje med sajten.

## Läge (2026-12-05)
Byggt och testat, se `figma-plugin/README.md`. Verifierat i en riktig Figma-fil:
- **Alias fungerar** för TIMING och EASING, även mellan kollektioner och per mode.
- Springs lagras bara som `bounce`; formeln är `bounce = max(0, 1 − ζ)`, uppmätt mot
  `figma.motion.physicalSpringToNormalized`. Den fysiska springen sparas i plugin-data.
- Scopes går inte att sätta på TIMING/EASING (felmeddelande), Web code syntax går.
- Pluginets egen executor körd mot filen; inventariet ligger som fixture i testerna.

Kvar: plugin-id från Figma och publicering (checklista i pluginets README).

## Öppna frågor (från planeringen)
- **Kan EASING-/TIMING-variabler aliasa varandra?** Intent-lagret hänger på det. Om
  inte: intents blir kopior med värde, och kopplingen sparas i plugin-data.
- Hur ser `MotionEasing` ut för cubic-bézier jämfört med spring, och går en Cadence-spring
  (stiffness/damping, ingen mass) tur och retur utan förlust?
- Motion-API:t är beta. Hur skyddar vi oss mot breaking changes (versionera mappningen)?
- Dev Mode-plugins verkar inte kunna läsa Motion-data (forumtråd, juni 2026).
  Läser Dev Mode *variablerna* även om det inte läser animationerna?
- Namnkonvention för kollektioner och variabler (`motion/duration/base`?) som
  matchar CSS-exportens namn, så Figma och kod säger samma sak.
- ~~Publicering i Community eller bara privat/organisation till att börja med?~~
  Beslutat 2026-12-21: publikt i Community, från det privata Figma-kontot.
- Hur testas pluginet? Main-thread-logiken (mappning + skriv-plan) som ren funktion med
  en mockad `figma`, i samma anda som smoke-sviten.
