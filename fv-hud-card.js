/* FV HUD Card — Fotovoltaico a tutta pagina: flusso di energia con 8 utenze, indicatori con soglie e storico,
 * impostazioni inverter protette da password, storico a più serie.
 * Modalità singolo inverter (1-4 MPPT, 1-2 batterie), multi inverter (fino a 3, una fase ciascuno, 1-4 MPPT ciascuno) o inverter trifase (3 zone + uscita trifase);
 * uscita UPS (backup) con le sue utenze, bordo dei cerchi MPPT a fasce di rendimento;
 * ogni cerchio / utenza apre un popup con il grafico (potenza, tensione, corrente, SOC).
 * Installazione: HACS / Marketplace (consigliata) oppure risorsa JavaScript module /local/fv-hud-card.js
 * Uso:  type: custom:fv-hud-card  (si configura dall'editor visuale)
 */
const FV_VERSION = '1.77.1';

/* ---------- costi e bolletta: fasce orarie, periodi e calcolo ---------- */
const FV_BILL_LBL = { fixed: ['Energia'], bi: ['F1', 'F23'], night: ['Giorno', 'Notte e festivi'], tiers: ['F1', 'F2', 'F3'] };
function fvBillBands(t) { return FV_BILL_LBL[t] || FV_BILL_LBL.fixed; }
/* regole standard ARERA: fascia (0 = F1, 1 = F2), giorni (wd lun-ven, ws lun-sab, sat sabato, sun domenica e festivi), ore di inizio e fine; il resto va all'ultima fascia */
function fvBillStd(t) {
  if (t === 'bi') return [{ b: 0, d: 'wd', a: 8, z: 19 }];
  if (t === 'night') return [{ b: 0, d: 'ws', a: 7, z: 23 }];
  if (t === 'tiers') return [{ b: 0, d: 'wd', a: 8, z: 19 }, { b: 1, d: 'wd', a: 7, z: 8 }, { b: 1, d: 'wd', a: 19, z: 23 }, { b: 1, d: 'sat', a: 7, z: 23 }];
  return [];
}
function fvEaster(y) { const a = y % 19; const b = Math.floor(y / 100); const c = y % 100; const d = Math.floor(b / 4); const e = b % 4; const f = Math.floor((b + 8) / 25); const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30; const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451); const mo = Math.floor((h + l - 7 * m + 114) / 31); const da = ((h + l - 7 * m + 114) % 31) + 1; return new Date(y, mo - 1, da); }
function fvHoliday(d) {
  const m = d.getMonth() + 1; const g = d.getDate();
  if ([[1, 1], [1, 6], [4, 25], [5, 1], [6, 2], [8, 15], [11, 1], [12, 8], [12, 25], [12, 26]].some((x) => x[0] === m && x[1] === g)) return true;
  const e = fvEaster(d.getFullYear()); const pm = new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1); return d.getMonth() === pm.getMonth() && g === pm.getDate();
}
function fvDayType(d) { const w = d.getDay(); if (w === 0 || fvHoliday(d)) return 'sun'; return w === 6 ? 'sat' : 'wd'; }
function fvBand(d, b) {
  const t = b.type || 'fixed'; const n = fvBillBands(t).length; if (n < 2) return 0;
  const rules = b.sched === 'c' && Array.isArray(b.rules) && b.rules.length ? b.rules : fvBillStd(t); const dt = fvDayType(d); const h = d.getHours();
  for (const r of rules) {
    const dd = r.d; const ok = dd === 'all' || dd === dt || (dd === 'ws' && dt !== 'sun') || (dd === 'wd' && dt === 'wd');
    if (ok && h >= Number(r.a) && h < Number(r.z)) return Math.min(n - 1, Math.max(0, Number(r.b) || 0));
  }
  return n - 1;
}
function fvAddM(d, n) { const x = new Date(d.getFullYear(), d.getMonth() + n, 1); x.setDate(Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate())); return x; }
function fvIso(x) { return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
/* periodo di fatturazione in corso: parte dalla data scelta e avanza di 1 (mensile) o 2 (bimestrale) mesi */
function fvBillPer(b, now) {
  const n = b.period === 'mo' ? 1 : 2; let s0 = b.start ? new Date(b.start + 'T00:00:00') : null;
  if (!s0 || isNaN(s0)) { s0 = new Date(now.getFullYear(), now.getMonth(), 1); if (n === 2 && now.getMonth() % 2 === 1) s0 = new Date(now.getFullYear(), now.getMonth() - 1, 1); }
  let k = 0; let g = 0;
  if (s0 <= now) { while (fvAddM(s0, (k + 1) * n) <= now && g++ < 600) k++; } else { while (fvAddM(s0, k * n) > now && g++ < 600) k--; }
  return { s: fvAddM(s0, k * n), e: fvAddM(s0, (k + 1) * n), n };
}
/* storico automatico: chiave nell'archivio utente di Home Assistant (legata al contatore), sovrapposizioni e unione con lo storico manuale */
function fvBillKey(c) {
  const g = c.grid || {}; const ids = g.energy_entity ? [g.energy_entity] : (c.mode === 'multi' ? (c.inverters || []).map((v) => v.phase && v.phase.energy_entity).filter(Boolean) : []);
  return 'fv_hud_bills_' + (ids.join('_') || 'x').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 80);
}
function fvOverlap(a, b) { return a.from < b.to && a.to > b.from; }
/* le bollette inserite a mano hanno la precedenza sulle stimate dello stesso periodo; si tengono al massimo `mx` voci, scartando le più vecchie */
function fvBillMerge(manual, est, mx) {
  const m = (manual || []).filter((h) => h && h.from && h.to); const e = (est || []).filter((h) => h && h.from && h.to && !m.some((x) => fvOverlap(x, h)));
  return m.concat(e.map((h) => Object.assign({}, h, { est: true }))).sort((a, b) => (a.from < b.from ? -1 : 1)).slice(-mx);
}
function fvBillCalc(b, kb, days, per) {
  const P = b.prices || {}; const N = (x) => Number(x) || 0; let en = 0; kb.forEach((k, i) => { en += k * N(P['p' + (i + 1)]); });
  const kwh = kb.reduce((a, x) => a + x, 0); const rete = kwh * N(b.network); const qf = N(b.fixed_month) * days / 30; const qp = N(b.power_kw) * N(b.power_price) * days / 30; const ac = kwh * N(b.excise);
  const vat = b.vat == null || b.vat === '' ? 10 : N(b.vat); const iv = (en + rete + qf + qp + ac) * vat / 100; const tb = en + rete + qf + qp + ac + iv; const tvy = b.tv_year != null && b.tv_year !== '' ? N(b.tv_year) : N(b.tv) * 10; let tvn = 0; if (per && per.s) { for (let i = 0; i < (per.n || 1); i++) { if (fvAddM(per.s, i).getMonth() < 10) tvn++; } } const tv = tvy / 10 * tvn;
  return { kwh, en, rete, qf, qp, ac, iv, tb, tv, vat, tot: tb + tv };
}

/* Lingue dell'interfaccia: la chiave dei dizionari è il testo italiano originale; {0}, {1}… sono i valori inseriti. */
const FV_UI = ['it', 'en', 'es', 'fr', 'de'];
const FV_BILL_TYPES = [['fixed', 'Prezzo fisso'], ['bi', 'Biorario'], ['night', 'Notte e festivi'], ['tiers', 'A fasce']];
const FV_LANG_OPTS = [['', 'Automatica (come Home Assistant)'], ['it', 'Italiano'], ['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch']];
const FV_TR = {
  en: {"STIMATA": "ESTIMATED", "Calcolata in automatico: modificala per inserire l'importo reale.": "Calculated automatically: edit it to enter the real amount.", "STIMATA: calcolata in automatico con i tuoi prezzi. Per l'importo reale modificala nell'editor (Costi e bolletta).": "ESTIMATED: calculated automatically with your prices. For the real amount, edit it in the editor (Costs and bill).", "A fine periodo la bolletta viene aggiunta da sola come STIMATA; quando vuoi, modificala con l'importo reale.": "At the end of the period the bill is added automatically as ESTIMATED; edit it with the real amount whenever you like.", "Automatica (come Home Assistant)": "Automatic (same as Home Assistant)", "Fulmine": "Lightning", "Ventola": "Fan", "Lavatrice": "Washing machine", "Cucina": "Kitchen", "Computer": "Computer", "Presa": "Socket", "Televisore": "TV", "Auto": "Car", "Luce": "Light", "Caldaia": "Boiler", "Clima": "A/C", "Acqua": "Water", "Pompa": "Pump", "Stufa": "Heater", "Inverter": "Inverter", "Casa": "Home", "Contatore": "Meter", "Configurazione mancante": "Missing configuration", "Elemento": "Item", "Chiudi": "Close", "Solare": "Solar", "Batteria": "Battery", "Batteria {0}": "Battery {0}", "Storico {0}": "History {0}", "Sottocarico": "Sub-load", "Sottocarichi": "Sub-loads", "Sottocarichi {0}": "Sub-loads {0}", "UTENZA": "LOAD", "Inverter {0}": "Inverter {0}", "TOCCA PER LO STORICO": "TAP FOR HISTORY", "{0} · SOTTOCARICHI": "{0} · SUB-LOADS", "{0} SOTTOCARICO": "{0} SUB-LOAD", "{0} SOTTOCARICHI": "{0} SUB-LOADS", "Carichi non monitorati {0}": "Unmonitored loads {0}", "Carichi non monitorati": "Unmonitored loads", "Impostazioni {0}": "Settings {0}", "IN {0}": "IN {0}", "IMPOSTAZIONI": "SETTINGS", "Impostazioni inverter": "Inverter settings", "OUT {0}": "OUT {0}", "IMPOSTA": "SET", "BATTERIA PIENA": "BATTERY FULL", "PIENA TRA {0}": "FULL IN {0}", "SOTTO IL {0} %": "BELOW {0} %", "{0} % TRA {1}": "{0} % IN {1}", "{0} carica": "{0} charge", "{0} potenza": "{0} power", "Rete": "Grid", "INVERTER": "INVERTER", "IN": "IN", "CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE": "ENERGY CHAIN · SOURCES › INVERTER › HOME › LOADS", "Apri l'editor della card e collega le entità: fonti, utenze, indicatori, inverter e storico.": "Open the card editor and link your entities: sources, loads, indicators, inverters and history.", "SOLARE": "SOLAR", "RETE": "GRID", "BATTERIA": "BATTERY", "TRIFASE": "THREE-PHASE", "Rete Enel": "Utility grid", "INVERTER {0}": "INVERTER {0}", "Fase L{0}": "Phase L{0}", "Casa {0}": "Home {0}", "RETE TRIFASE": "THREE-PHASE GRID", "{0} INVERTER": "{0} INVERTERS", "{0} INVERTER · {0} CASE CON LE LORO UTENZE": "{0} INVERTERS · {0} HOMES WITH THEIR LOADS", "Dettaglio batterie": "Battery details", "BATTERIE": "BATTERIES", "IN CARICA": "CHARGING", "IN SCARICA": "DISCHARGING", "FERMA": "IDLE", "BATTERIE · TOTALE": "BATTERIES · TOTAL", "{0} batteria, una per inverter": "{0} battery, one per inverter", "{0} batterie, una per inverter": "{0} batteries, one per inverter", "IN EQUILIBRIO": "BALANCED", "POTENZA NETTA": "NET POWER", "CARICA MEDIA": "AVERAGE CHARGE", "ENTRA · {0} batt.": "CHARGING · {0} batt.", "ESCE · {0} batt.": "DISCHARGING · {0} batt.", "INDICATORI": "INDICATORS", "Carico lo storico…": "Loading history…", "Nessun dato nel periodo": "No data in this period", "MIN": "MIN", "MEDIA": "AVG", "MAX": "MAX", "non disp.": "n/a", "POTENZA": "POWER", "TENSIONE": "VOLTAGE", "CORRENTE": "CURRENT", "PRELIEVO DALLA RETE": "GRID IMPORT", "IMMISSIONE IN RETE": "GRID EXPORT", "INGRESSO SOLARE": "SOLAR INPUT", "SOC AUTO": "CAR SOC", "SOGLIE": "THRESHOLDS", "Chiudi storico": "Close history", "STORICO": "HISTORY", "Aggiungi le serie del grafico dall'editor.": "Add the chart series from the editor.", "PASSWORD PER MODIFICARE LE IMPOSTAZIONI": "PASSWORD TO CHANGE SETTINGS", "PASSWORD PER COMANDARE GLI INTERRUTTORI": "PASSWORD TO OPERATE THE SWITCHES", "Annulla": "Cancel", "Cancella": "Clear", "PASSWORD ERRATA": "WRONG PASSWORD", "SBLOCCATO · SI RIBLOCCA TRA {0} s": "UNLOCKED · RELOCKS IN {0} s", "BLOCCA": "LOCK", "IMPOSTAZIONI E INTERRUTTORI PROTETTI DA PASSWORD": "SETTINGS AND SWITCHES ARE PASSWORD PROTECTED", "Diminuisci": "Decrease", "Aumenta": "Increase", "Sblocca con password per modificare": "Unlock with password to edit", "NON DISPONIBILE": "UNAVAILABLE", "ATTIVO": "ON", "SPENTO": "OFF", "Inverter FV": "PV inverter", "Aggiungi impostazioni, interruttori e letture dall'editor.": "Add settings, switches and readings from the editor.", "INVERTER · IMPOSTAZIONI": "INVERTER · SETTINGS", "ONLINE": "ONLINE", "OFFLINE": "OFFLINE", "dominio.nome_entita": "domain.entity_name", "↑ Su": "↑ Up", "↓ Giù": "↓ Down", "Elimina": "Delete", "da configurare": "to be set up", "Potenza del sottocarico (W o kW)": "Sub-load power (W or kW)", "Nome": "Name", "Sottocarichi ({0}/{1})": "Sub-loads ({0}/{1})", "Dettagliano questa utenza: sul quadrato appare un pulsante che apre l'elenco dei sottocarichi con il loro storico.": "They break this load down: a button appears on the tile that opens the list of sub-loads with their history.", "+ Aggiungi sottocarico": "+ Add sub-load", "Potenza prodotta (W o kW) — con il secondo MPPT compilato è quella dell'MPPT 1": "Power produced (W or kW) — when the second MPPT is filled in, this is MPPT 1 only", "Testo sotto il valore": "Text under the value", "Tensione di stringa (V, opzionale: appare nel grafico)": "String voltage (V, optional: shown in the chart)", "Corrente di stringa (A, opzionale: se vuota la calcolo da potenza / tensione)": "String current (A, optional: if empty it is computed from power / voltage)", "Potenza dell'MPPT {0} (W o kW)": "MPPT {0} power (W or kW)", "Tensione di stringa (V, opzionale)": "String voltage (V, optional)", "Corrente di stringa (A, opzionale)": "String current (A, optional)", "Con più MPPT la card mostra i cerchi affiancati che si uniscono in una sola linea verso l'inverter; il totale solare è la somma (fino a 4 MPPT).": "With several MPPTs the card shows the circles side by side, merging into a single line towards the inverter; the solar total is their sum (up to 4 MPPTs).", "Potenza prelevata dalla rete (W o kW)": "Power drawn from the grid (W or kW)", "Tensione di rete (opzionale)": "Grid voltage (optional)", "Frequenza di rete in Hz (opzionale, mostrata nel riquadro inverter)": "Grid frequency in Hz (optional, shown in the inverter box)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario). L'immissione in rete è negativa e il grafico la mostra sotto lo zero.": "Positive power = drawn from the grid (uncheck if your sensor works the other way round). Export to the grid is negative and the chart shows it below zero.", "Potenza della batteria (W o kW)": "Battery power (W or kW)", "Carica della batteria (%)": "Battery charge (%)", "Batteria 1": "Battery 1", "Capacità totale del pacco (kWh)": "Total pack capacity (kWh)", "es. 10,24": "e.g. 10.24", "Carica residua desiderata (%)": "Desired remaining charge (%)", "La capacità è quella di tutto il pacco (somma delle batterie). Con la capacità impostata compare il tempo stimato: in carica, quanto manca al 100 %; in scarica, quanto resta prima della carica residua desiderata.": "The capacity is that of the whole pack (sum of the batteries). With the capacity set, an estimated time appears: while charging, the time left to 100 %; while discharging, the time left before the desired remaining charge.", "Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)": "Positive power = charging (uncheck if your sensor works the other way round)", "Potenza della batteria 2 (W o kW)": "Battery 2 power (W or kW)", "Carica della batteria 2 (%)": "Battery 2 charge (%)", "Batteria 2": "Battery 2", "Se compilata, la card mostra due cerchi batteria affiancati. Se lasci vuoto ne mostra uno solo.": "If filled in, the card shows two battery circles side by side. If left empty it shows just one.", "Batteria 2 (opzionale)": "Battery 2 (optional)", "Consumo della casa (opzionale: se vuoto lo calcolo dai flussi)": "Home consumption (optional: if empty it is computed from the flows)", "Potenza dell'utenza (W o kW)": "Load power (W or kW)", "Icona": "Icon", "Testo sotto il nome (opzionale)": "Text under the name (optional)", "es. CLIMA": "e.g. A/C", "…oppure entità da mostrare sotto il nome (es. umidità)": "…or an entity to show under the name (e.g. humidity)", "Carica dell'auto in % (per auto / wallbox, opzionale: appare sopra e nel grafico)": "Car charge in % (for car / wallbox, optional: shown above and in the chart)", "Da questo valore in su": "From this value up", "Colore": "Color", "Entità": "Entity", "Unità (vuoto = quella dell'entità)": "Unit (empty = the entity's own)", "Minimo della barra": "Bar minimum", "Massimo della barra": "Bar maximum", "Decimali": "Decimals", "auto": "auto", "Colori e soglie": "Colors and thresholds", "Colore di base (sotto la prima soglia)": "Base color (below the first threshold)", "Nessuna soglia: l'indicatore resta sempre del colore di base.": "No thresholds: the indicator always keeps the base color.", "+ Aggiungi soglia": "+ Add threshold", "Disattiva le soglie di questo indicatore (le righe restano salvate)": "Turn off the thresholds of this indicator (the rows stay saved)", "Ogni soglia vale «da questo valore in su». Le soglie si possono mettere in qualsiasi ordine e quante ne vuoi.": "Each threshold means \"from this value up\". Thresholds can be in any order and as many as you like.", "Entità (select o number)": "Entity (select or number)", "Aspetto (per le select)": "Look (for selects)", "Automatico (3 opzioni o meno: pulsanti, altrimenti elenco)": "Automatic (3 options or fewer: buttons, otherwise a list)", "Pulsanti": "Buttons", "Elenco a discesa": "Dropdown list", "Entità (W o kW)": "Entity (W or kW)", "MPPT {0} (opzionale)": "MPPT {0} (optional)", "MPPT {0}": "MPPT {0}", "Potenza (W o kW)": "Power (W or kW)", "Carica dell'auto in % (per auto / wallbox, opzionale)": "Car charge in % (for car / wallbox, optional)", "Fase di rete": "Grid phase", "Potenza della fase (W o kW)": "Phase power (W or kW)", "Tensione della fase (opzionale)": "Phase voltage (optional)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario: l'immissione in rete diventa negativa nel grafico)": "Positive power = drawn from the grid (uncheck if your sensor works the other way round: export to the grid becomes negative in the chart)", "Solare (MPPT)": "Solar (MPPT)", "Capacità (kWh)": "Capacity (kWh)", "es. 5,12": "e.g. 5.12", "Utenze ({0}/{1})": "Loads ({0}/{1})", "+ Aggiungi utenza": "+ Add load", "Impostazioni inverter (popup dell'inverter)": "Inverter settings (inverter popup)", "Titolo": "Title", "Se compili almeno un campo, il riquadro dell'inverter diventa cliccabile e apre queste impostazioni. La password è quella della sezione «Inverter».": "If you fill in at least one field, the inverter box becomes clickable and opens these settings. The password is the one in the \"Inverter\" section.", "Impostazioni (select / number)": "Settings (select / number)", "+ Aggiungi impostazione": "+ Add setting", "Interruttori": "Switches", "+ Aggiungi interruttore": "+ Add switch", "Letture": "Readings", "+ Aggiungi lettura": "+ Add reading", "Lingua": "Language", "Fotovoltaico": "Photovoltaic", "Sopra il titolo": "Above the title", "ENERGIA": "ENERGY", "Modalità": "Mode", "Singolo inverter": "Single inverter", "Multi inverter (fino a 3, uno per fase)": "Multi inverter (up to 3, one per phase)", "Multi inverter: ogni inverter ha la sua fase di rete, i suoi MPPT, la sua batteria e le sue utenze. La sezione «Rete» resta quella della rete totale (se vuota la calcolo sommando le fasi).": "Multi inverter: each inverter has its own grid phase, MPPTs, battery and loads. The \"Grid\" section stays the total grid (if empty it is computed by summing the phases).", "Batteria unica collegata a più inverter: la capacità totale e la carica residua desiderata si impostano solo nel primo inverter (per i tempi di carica/scarica uso quella capacità; le potenze le sommo da tutti gli inverter)": "Single battery shared by several inverters: set the total capacity and desired remaining charge only on the first inverter (charge/discharge times use that capacity; powers are summed across all inverters)", "Generale": "General", "Fonti e casa": "Sources and home", "Nessuna utenza. Ne puoi aggiungere fino a {0}: ognuna ha la sua linea animata e la sua quota sul consumo.": "No loads. You can add up to {0}: each has its own animated line and its share of consumption.", "Inverter ({0}/{1})": "Inverters ({0}/{1})", "Nessun inverter. Aggiungine fino a {0} (uno per fase).": "No inverters. Add up to {0} (one per phase).", "+ Aggiungi inverter": "+ Add inverter", "Indicatori ({0}/{1})": "Indicators ({0}/{1})", "Aspetto": "Look", "Anello": "Ring", "Tessere con barra": "Tiles with bar", "Barra a soglie visibili": "Bar with visible thresholds", "Anello a soglie visibili": "Ring with visible thresholds", "Nessun indicatore. Ne puoi aggiungere fino a {0} (3 file da 6 su schermo largo). Toccandoli la card mostra lo storico a 24 ore e 7 giorni.": "No indicators. You can add up to {0} (3 rows of 6 on a wide screen). Tapping them shows the 24-hour and 7-day history.", "+ Aggiungi indicatore": "+ Add indicator", "Titolo delle letture": "Readings title", "Letture (Inverter FV)": "Readings (PV inverter)", "Password": "Password", "Proteggi con password": "Protect with password", "Password (solo cifre)": "Password (digits only)", "Si riblocca dopo (secondi)": "Relocks after (seconds)", "Proteggi le impostazioni": "Protect the settings", "Proteggi gli interruttori": "Protect the switches", "Una sola password sblocca tutto per il tempo indicato. Serve a evitare i tocchi involontari: la password resta scritta nella configurazione della plancia, quindi non è una protezione di sicurezza.": "A single password unlocks everything for the time set. It is meant to prevent accidental taps: the password is stored in the dashboard configuration, so it is not a security protection.", "Inverter: impostazioni, interruttori, letture": "Inverter: settings, switches, readings", "STORICO POTENZE": "POWER HISTORY", "Altezza del grafico (px)": "Chart height (px)", "Stile": "Style", "Linee": "Lines", "Linee con area": "Lines with area", "Intervalli selezionabili": "Selectable ranges", "Serie ({0}/{1})": "Series ({0}/{1})", "+ Aggiungi serie": "+ Add series", "Storico potenze": "Power history", "Versione installata": "Installed version", "Se dopo un aggiornamento qui vedi ancora il numero vecchio, la pagina sta usando il file in cache: controlla che la risorsa punti al file nuovo e ricarica.": "If after an update you still see the old number here, the page is using the cached file: check that the resource points to the new file and reload.", "Informazioni": "About", "24 H": "24 H", "7 G": "7 D", "30 G": "30 D", "24 ore": "24 hours", "7 giorni": "7 days", "30 giorni": "30 days", "Secondo MPPT (opzionale)": "Second MPPT (optional)", "Terzo MPPT (opzionale)": "Third MPPT (optional)", "Quarto MPPT (opzionale)": "Fourth MPPT (optional)", "QUOTA SUL CONSUMO": "SHARE OF CONSUMPTION", "IMPOSTAZIONI INVERTER": "INVERTER SETTINGS", "ULTIME 24 ORE": "LAST 24 HOURS", "ULTIMI 7 GIORNI": "LAST 7 DAYS", "ULTIMI 30 GIORNI": "LAST 30 DAYS", "ENERGIA CONSUMATA": "ENERGY CONSUMED", "ENERGIA PRODOTTA": "ENERGY PRODUCED", "ENERGIA PRELEVATA": "ENERGY IMPORTED", "ENERGIA BATTERIA · ENTRATA E USCITA": "BATTERY ENERGY · IN AND OUT", "ENERGIA DELLA RETE · PRELIEVO E IMMISSIONE": "GRID ENERGY · IMPORT AND EXPORT", "rispetto a ieri": "vs yesterday", "rispetto alla settimana prima": "vs the previous week", "rispetto al mese prima": "vs the previous month", "rispetto all'anno prima": "vs the previous year", "PRELEVATA": "IMPORTED", "IMMESSA": "EXPORTED", "Caricamento…": "Loading…", "Impossibile leggere le statistiche di energia": "Could not read the energy statistics", "Nessun dato di energia in questo periodo": "No energy data for this period", "Tocca una barra per il dettaglio": "Tap a bar for details", "SALDO": "BALANCE", "MEDIA / ORA": "AVG / HOUR", "MEDIA / MESE": "AVG / MONTH", "MEDIA / GIORNO": "AVG / DAY", "PICCO": "PEAK", "MINIMO": "MINIMUM", "GIORNO": "DAY", "SETTIMANA": "WEEK", "MESE": "MONTH", "ANNO": "YEAR", "OGGI": "TODAY", "Periodo precedente": "Previous period", "Periodo successivo": "Next period", "Scegli la data": "Pick a date", "Energia consumata: contatore in kWh (opzionale)": "Energy consumed: meter in kWh (optional)", "Energia prodotta: contatore in kWh (opzionale)": "Energy produced: meter in kWh (optional)", "Energia prelevata dalla rete: contatore in kWh (opzionale)": "Energy imported from the grid: meter in kWh (optional)", "Energia immessa in rete: contatore in kWh (opzionale)": "Energy exported to the grid: meter in kWh (optional)", "Energia in carica: contatore in kWh (opzionale)": "Energy charged: meter in kWh (optional)", "Energia in scarica: contatore in kWh (opzionale)": "Energy discharged: meter in kWh (optional)", "I contatori di energia (kWh) devono essere sensori con totale che cresce (state_class total_increasing o total), registrati da Home Assistant. Con un contatore configurato, il popup mostra l'energia per giorno, settimana, mese e anno.": "Energy meters (kWh) must be sensors with an ever-increasing total (state_class total_increasing or total), recorded by Home Assistant. With a meter set, the popup shows the energy per day, week, month and year.", "MPPT · ENERGIA TOTALE": "MPPT · TOTAL ENERGY", "SOMMA DEGLI {0} MPPT": "SUM OF {0} MPPTs", "BATTERIE · ENERGIA TOTALE": "BATTERIES · TOTAL ENERGY", "SOMMA DELLE 2 BATTERIE": "SUM OF THE 2 BATTERIES", "Energia totale MPPT": "Total MPPT energy", "Energia totale batterie": "Total battery energy", "Energia prodotta totale di tutti gli MPPT: contatore in kWh (opzionale, con 2 o più MPPT)": "Total energy produced by all MPPTs: meter in kWh (optional, with 2 or more MPPTs)", "Energia in carica totale delle due batterie: contatore in kWh (opzionale)": "Total energy charged into the two batteries: meter in kWh (optional)", "Energia in scarica totale delle due batterie: contatore in kWh (opzionale)": "Total energy discharged from the two batteries: meter in kWh (optional)", "Se hai un solo contatore che somma tutti gli MPPT, mettilo qui: sul punto dove le linee si uniscono compare un pallino che apre l'energia per giorno, settimana, mese e anno. Con un solo MPPT usa il campo qui sopra.": "If you have a single meter that sums all MPPTs, put it here: a small dot appears where the lines join and opens the energy per day, week, month and year. With a single MPPT use the field above.", "Se hai un solo contatore che somma le due batterie, mettilo nei due campi «totale»: sul punto dove le linee delle batterie si uniscono compare un pallino che apre l'energia entrata e uscita. Con una sola batteria usa i campi della Batteria 1.": "If you have a single meter that sums the two batteries, put it in the two «total» fields: a small dot appears where the battery lines join and opens the energy in and out. With a single battery use the Battery 1 fields.", "AUTO {0}": "CAR {0}", "Nome del SOC 1 (es. Renault 5)": "Name of SOC 1 (e.g. Renault 5)", "Carica della seconda auto in % (opzionale)": "Second car charge in % (optional)", "Nome del SOC 2": "Name of SOC 2", "Carica della terza auto in % (opzionale)": "Third car charge in % (optional)", "Nome del SOC 3": "Name of SOC 3", "Con più di un SOC il popup mostra una scheda per ciascuno (con il nome che scegli) e sulla tile i valori si alternano ogni 5 secondi con la dicitura AUTO 1, AUTO 2, AUTO 3.": "With more than one SOC the popup shows a tab for each (with the name you choose) and on the tile the values alternate every 5 seconds labelled CAR 1, CAR 2, CAR 3.", "SPEGNI": "TURN OFF", "ACCENDI": "TURN ON", "AVVIA": "START", "ACCESO": "ON", "INVIO COMANDO…": "SENDING COMMAND…", "Pulsante di comando nel popup": "Control button in the popup", "Entità da comandare (opzionale)": "Entity to control (optional)", "Nome del pulsante": "Button name", "Nome del pulsante quando è attivo": "Button name when active", "Nel popup di questa utenza compare un pulsante per accendere o spegnere l'entità scelta (switch, luce, ecc.). Con button, input_button, script e scene il pulsante la avvia soltanto.": "The popup of this load shows a button to turn the chosen entity on or off (switch, light, etc.). With button, input_button, script and scene the button only starts it.", "Entità non disponibile o non valida": "Entity unavailable or invalid", "AGGIORNATO {0}": "UPDATED {0}", "{0} s fa": "{0} s ago", "{0} min fa": "{0} min ago", "{0} h {1} min fa": "{0} h {1} min ago", "Allerta entità": "Entity alert", "MPPT": "MPPT", "Casa e utenze": "Home and loads", "Mostra un triangolo giallo sul cerchio o riquadro dell'entità quando Home Assistant la segnala non disponibile (unavailable), sconosciuta (unknown), vuota o inesistente. Scegli le sezioni da controllare.": "Shows a yellow triangle on the entity's circle or tile when Home Assistant reports it as unavailable, unknown, empty or non-existent. Choose which sections to monitor.", "+ Aggiungi bolletta": "+ Add bill", "+ Aggiungi fascia oraria": "+ Add time band", "A fasce": "By time bands", "A fine periodo, a questo ritmo:": "At the end of the period, at this pace:", "Accisa": "Excise duty", "Accisa (€/kWh)": "Excise duty (€/kWh)", "Al (escluso)": "To (excluded)", "Alle ore": "Until hour", "Altre voci": "Other items", "Apri bollette": "Open bills", "BOLLETTA": "BILL", "BOLLETTE": "BILLS", "Bimestrale": "Every two months", "Biorario": "Two-band", "COSTO MEDIO": "AVERAGE COST", "Calcolo bolletta": "Bill calculation", "Canone TV": "TV licence fee", "Canone TV (€/mese)": "TV licence fee (€/month)", "Canone TV (€/anno, 10 rate gen–ott)": "TV licence fee (€/year, 10 instalments Jan–Oct)", "Costi e bolletta": "Costs and bill", "Dal": "From", "Dalle ore": "From hour", "Data di partenza del calcolo (inizio di un periodo di fatturazione)": "Calculation start date (start of a billing period)", "Domenica e festivi": "Sunday and holidays", "ENERGIA IMMESSA IN RETE": "ENERGY FED INTO THE GRID", "Energia": "Energy", "Energia (kWh)": "Energy (kWh)", "F23": "F23", "Fascia": "Band", "Fatturazione": "Billing", "GIORNO {0}/{1}": "DAY {0}/{1}", "Giorni": "Days", "Giorno": "Day", "IMMESSI OGGI": "FED IN TODAY", "IVA (%)": "VAT (%)", "IVA {0} %": "VAT {0} %", "Imposta il prezzo nell'editor": "Set the price in the editor", "Lun–Sab": "Mon–Sat", "Lun–Ven": "Mon–Fri", "Massimo {0} bollette (un anno).": "At most {0} bills (one year).", "Mensile": "Monthly", "Mostra il calcolo della bolletta": "Show the bill calculation", "Mostra ricavo energia immessa": "Show revenue from energy fed in", "Nessuna bolletta nello storico. Aggiungile dall'editor della card (Costi e bolletta).": "No bills in the history. Add them from the card editor (Costs and bill).", "Notte e festivi": "Night and holidays", "Orari": "Hours", "Orari delle fasce": "Band hours", "Orari interi (0–24). Quello che non rientra nelle fasce indicate va all'ultima fascia: {0}. I festivi nazionali contano come domenica.": "Whole hours (0–24). Anything outside the listed bands goes to the last band: {0}. National holidays count as Sunday.", "PRELIEVO PER FASE": "DRAW PER PHASE", "PROSSIMA BOLLETTA · STIMA IN TEMPO REALE": "NEXT BILL · REAL-TIME ESTIMATE", "Per la stima della bolletta scegli il contatore dell'energia prelevata della Rete (Fonti e casa).": "To estimate the bill, choose the Grid energy-drawn meter (Sources and home).", "Personalizzati": "Custom", "Potenza impegnata (kW)": "Contracted power (kW)", "Prezzi": "Prices", "Prezzo energia (€/kWh)": "Energy price (€/kWh)", "Prezzo energia immessa in rete (€/kWh)": "Price of energy fed into the grid (€/kWh)", "Prezzo fisso": "Fixed price", "Prezzo {0} (€/kWh)": "{0} price (€/kWh)", "Quota fissa": "Fixed charge", "Quota fissa (€/mese)": "Fixed charge (€/month)", "Quota potenza": "Power charge", "Quota potenza (€/kW al mese)": "Power charge (€/kW per month)", "RICAVO": "REVENUE", "Rete e oneri": "Network and charges", "Rete e oneri (€/kWh)": "Network and charges (€/kWh)", "Ricavo energia immessa": "Revenue from energy fed in", "STORICO · ULTIMI 12 MESI · {0} BOLLETTE": "HISTORY · LAST 12 MONTHS · {0} BILLS", "Sabato": "Saturday", "Serve il contatore dell'energia immessa nella Rete (Fonti e casa). Sotto il cerchio Rete compaiono i kWh immessi oggi e nel popup della Rete il ricavo.": "It needs the Grid energy-fed-in meter (Sources and home). Under the Grid circle the kWh fed in today appear, and the revenue in the Grid popup.", "Serve il contatore dell'energia prelevata della Rete (Fonti e casa). Il ricavo dell'energia immessa non fa parte della bolletta.": "It needs the Grid energy-drawn meter (Sources and home). Revenue from energy fed in is not part of the bill.", "Standard (ARERA)": "Standard (ARERA)", "Standard: F1 lun–ven 8–19; F2 lun–ven 7–8 e 19–23, sabato 7–23; F3 il resto (notte, domenica e festivi).": "Standard: F1 Mon–Fri 8–19; F2 Mon–Fri 7–8 and 19–23, Saturday 7–23; F3 the rest (night, Sunday and holidays).", "Standard: F1 lun–ven 8–19; F23 il resto (sera, notte, sabato, domenica e festivi).": "Standard: F1 Mon–Fri 8–19; F23 the rest (evening, night, Saturday, Sunday and holidays).", "Standard: giorno lun–sab 7–23; notte e festivi il resto.": "Standard: day Mon–Sat 7–23; night and holidays the rest.", "Storico bollette": "Bill history", "TOTALE 12 MESI": "12-MONTH TOTAL", "Tipo di contratto": "Contract type", "Totale bolletta": "Bill total", "Totale da pagare": "Total to pay", "Tutti i giorni": "Every day", "Valuta": "Currency", "al giorno": "per day", "finora": "so far", "giorno {0} di {1}": "day {0} of {1}", "nel periodo": "in the period", "per kWh, tutto compreso": "per kWh, all included", "prima bolletta dello storico": "first bill in the history", "rispetto alla precedente": "compared with the previous one", "{0} bollette": "{0} bills", "CARICHI": "LOADS", "Percentuale dei carichi sul totale delle uscite degli inverter (invece che sull'inverter che li alimenta)": "Load percentage on the total of all inverter outputs (instead of the inverter that feeds them)", "RESET": "RESET", "Pizzica per zoomare · doppio tocco = reset": "Pinch to zoom · double tap = reset", "Trascina per ingrandire · doppio click = reset": "Drag to zoom in · double click = reset", "Trascina la barra per scorrere nel tempo.": "Drag the bar to scroll through time.", "Carichi trifase": "Three-phase loads", "CARICHI TRIFASE": "THREE-PHASE LOADS", "CARICHI 3F": "3P LOADS", "Carico trifase": "Three-phase load", "CARICO TRIFASE": "THREE-PHASE LOAD", "Stimato: totale diviso 3": "Estimated: total divided by 3", "Totale: L1 + L2 + L3": "Total: L1 + L2 + L3", "Totale: sensore totale": "Total: total sensor", "Totale: somma dei carichi": "Total: sum of the loads", "{0} carico alimentato da L1 + L2 + L3": "{0} load fed by L1 + L2 + L3", "{0} carichi alimentati da L1 + L2 + L3": "{0} loads fed by L1 + L2 + L3", "Nessun carico trifase inserito": "No three-phase loads added", "TOTALE · {0} MPPT": "TOTAL · {0} MPPT", "SOMMA DEI 3 SENSORI L1 + L2 + L3": "SUM OF THE 3 SENSORS L1 + L2 + L3", "SENSORE TOTALE": "TOTAL SENSOR", "SOMMA DEI CARICHI INSERITI": "SUM OF THE LOADS ADDED", "Grafico per fase non disponibile: imposta i 3 sensori di potenza L1 · L2 · L3 dei carichi trifase per vederlo.": "Per-phase chart not available: set the 3 power sensors L1 · L2 · L3 of the three-phase loads to see it.", "SENSORI L1 · L2 · L3 DEL CARICO": "LOAD SENSORS L1 · L2 · L3", "SOLO SENSORE TOTALE · FASI STIMATE": "TOTAL SENSOR ONLY · PHASES ESTIMATED", "Grafici per fase non disponibili: imposta i sensori di potenza L1 · L2 · L3 di questo carico per vederli.": "Per-phase charts not available: set the power sensors L1 · L2 · L3 of this load to see them.", "CARICHI · TOTALE": "LOADS · TOTAL", "PER FASE: CASA + QUOTA CARICHI 3F": "PER PHASE: HOME + 3P LOAD SHARE", "PER FASE: CASA 1 · CASA 2 · CASA 3": "PER PHASE: HOME 1 · HOME 2 · HOME 3", "Per i grafici per fase servono i sensori Casa di tutti e 3 gli inverter.": "Per-phase charts need the Home sensors of all 3 inverters.", "QUOTA CARICHI 3F SU L{0}": "3P LOAD SHARE ON L{0}", "FASE L{0}": "PHASE L{0}", "INDIETRO": "BACK", "Dettaglio fase L{0}": "Phase L{0} detail", "POTENZA TOTALE": "TOTAL POWER", "MASSIMO 24 ORE": "MAX 24 HOURS", "MASSIMO 7 GIORNI": "MAX 7 DAYS", "ENERGIA 24 ORE": "ENERGY 24 HOURS", "ENERGIA 7 GIORNI": "ENERGY 7 DAYS", "Nessun dato": "No data", "CONTATORI L1 + L2 + L3": "METERS L1 + L2 + L3", "DA CONTATORE": "FROM METER", "STIMATA DALLA POTENZA": "ESTIMATED FROM POWER", "RICAVATA DAL CONTATORE TOTALE": "DERIVED FROM THE TOTAL METER", "IN PARTE STIMATA DALLA POTENZA": "PARTLY ESTIMATED FROM POWER", "CONTATORE CASA + 3F RICAVATA DAL TOTALE": "HOME METER + 3P DERIVED FROM TOTAL", "CONTATORI CASE + CARICHI 3F": "HOME METERS + 3P LOADS", "CONTATORI DELLE 3 CASE": "METERS OF THE 3 HOMES", "CONTATORE CASA {0} + CONTATORE 3F L{0}": "HOME {0} METER + 3P METER L{0}", "CONTATORE CASA {0}": "HOME {0} METER", "Uscita inverter": "Inverter output", "Potenza in uscita dell'inverter (opzionale: se vuoto la calcolo dai flussi)": "Inverter output power (optional: if empty I compute it from the flows)", "Potenza L{0} (opzionale)": "Power L{0} (optional)", "Energia L{0}: contatore in kWh (opzionale)": "Energy L{0}: meter in kWh (optional)", "Carichi trifase ({0}/{1})": "Three-phase loads ({0}/{1})", "Carichi alimentati da tutte e 3 le fasi (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3): servono 3 inverter. Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Loads fed by all 3 phases (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3): 3 inverters are needed. Rule: if you set both the total and the single phases, the card uses the phases (more precise). Power: without sensors I add up the loads below. Energy of a phase: if its meter is missing I derive it from the total energy meter; if that is missing too I estimate it from the power.", "Potenza ed energia totali (opzionali)": "Total power and energy (optional)", "Potenza totale (un sensore)": "Total power (one sensor)", "Energia totale: contatore in kWh (opzionale)": "Total energy: meter in kWh (optional)", "Carichi ({0}/{1})": "Loads ({0}/{1})", "Nessun carico trifase. Il cerchio compare anche senza carichi, se imposti il sensore totale o i 3 sensori di fase.": "No three-phase loads. The circle also appears without loads if you set the total sensor or the 3 phase sensors.", "+ Aggiungi carico trifase": "+ Add three-phase load", "Potenza totale (W o kW)": "Total power (W or kW)", "Percentuale delle utenze sul totale dell'impianto (3 case + carichi trifase) invece che sulla casa a cui sono collegate": "Load percentage on the whole system (3 homes + three-phase loads) instead of the home they are connected to", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla casa)": "Unmonitored loads percentage on the whole system (instead of the home)", "Basso": "Low", "Medio": "Medium", "Buono": "Good", "Ottimo": "Excellent", "Molto basso": "Very low", "RENDIMENTO {0} % DI {1}": "YIELD {0} % OF {1}", "UPS {0}": "UPS {0}", "Zona {0}": "Zone {0}", "{0} carico · da L1 + L2 + L3": "{0} load · from L1 + L2 + L3", "{0} carichi · da L1 + L2 + L3": "{0} loads · from L1 + L2 + L3", "solo sensori L1 · L2 · L3": "sensors L1 · L2 · L3 only", "solo sensore totale": "total sensor only", "USCITA UPS": "UPS OUTPUT", "Rete Enel trifase": "Three-phase grid", "non mon. {0} · {1} %": "unmon. {0} · {1} %", "Uscita trifase": "Three-phase output", "INVERTER TRIFASE": "THREE-PHASE INVERTER", "Uscita per fase": "Output per phase", "BARRA L1 · L2 · L3": "BUSBAR L1 · L2 · L3", "INVERTER TRIFASE · 3 ZONE (L1 · L2 · L3) + USCITA TRIFASE": "THREE-PHASE INVERTER · 3 ZONES (L1 · L2 · L3) + THREE-PHASE OUTPUT", "Non monitorati · {0} %": "Unmonitored · {0} %", "LOAD · INV. {0}": "LOAD · INV. {0}", "UPS · INV. {0}": "UPS · INV. {0}", "USCITA UPS (BACKUP)": "UPS OUTPUT (BACKUP)", "PER FASE: ZONA + QUOTA CARICHI 3F": "PER PHASE: ZONE + 3P LOAD SHARE", "PER FASE: ZONA 1 · ZONA 2 · ZONA 3": "PER PHASE: ZONE 1 · ZONE 2 · ZONE 3", "PER FASE: CASA + UPS + QUOTA CARICHI 3F": "PER PHASE: HOME + UPS + 3P LOAD SHARE", "PER FASE: CASA + UPS DI OGNI INVERTER": "PER PHASE: HOME + UPS OF EACH INVERTER", "Per i grafici per fase servono i sensori di tutte e 3 le zone.": "Per-phase charts need the sensors of all 3 zones.", "Con l’uscita UPS serve anche il suo sensore.": "With the UPS output its sensor is needed too.", "INVERTER TRIFASE · USCITA": "THREE-PHASE INVERTER · OUTPUT", "SENSORI DI USCITA L1 · L2 · L3": "OUTPUT SENSORS L1 · L2 · L3", "SENSORE DI USCITA TOTALE": "TOTAL OUTPUT SENSOR", "Grafico per fase non disponibile: imposta i 3 sensori di uscita L1 · L2 · L3 dell'inverter per vederlo.": "Per-phase chart not available: set the 3 output sensors L1 · L2 · L3 of the inverter to see it.", "USCITA L{0}": "OUTPUT L{0}", "USCITA": "OUTPUT", "Potenza di picco delle stringhe di questo MPPT (Wp, opzionale: serve per il rendimento)": "Peak power of the strings of this MPPT (Wp, optional: needed for the yield)", "Potenza di picco (Wp, opzionale: serve per il rendimento)": "Peak power (Wp, optional: needed for the yield)", "es. 3200": "e.g. 3200", "Fasi della rete (inverter trifase, opzionali)": "Grid phases (three-phase inverter, optional)", "Potenza prelevata L{0} (W o kW)": "Power drawn L{0} (W or kW)", "Senza il sensore totale la potenza di rete è la somma delle 3 fasi.": "Without the total sensor the grid power is the sum of the 3 phases.", "Scegli l'inverter: ognuno ha le sue impostazioni, i suoi interruttori e le sue letture. La password è una sola per tutti.": "Choose the inverter: each one has its own settings, switches and readings. There is a single password for all of them.", "{0} voce": "{0} item", "{0} voci": "{0} items", "Il riquadro {0} è cliccabile e apre queste impostazioni.": "The {0} box is clickable and opens these settings.", "Il riquadro {0} non è cliccabile: aggiungi almeno una voce con la sua entità.": "The {0} box is not clickable: add at least one item with its entity.", "Abilita l'uscita UPS (backup) dell'inverter": "Enable the inverter's UPS (backup) output", "Potenza dell'uscita UPS (W o kW)": "UPS output power (W or kW)", "Energia dell'uscita UPS: contatore in kWh (opzionale)": "UPS output energy: kWh meter (optional)", "La differenza tra il sensore dell'uscita UPS e la somma delle sue utenze diventa «Carichi non monitorati». Senza sensore la potenza UPS è la somma delle utenze. Il riquadro inverter mostra LOAD + UPS; se la casa non ha il suo sensore la calcolo togliendo l'UPS.": "The difference between the UPS output sensor and the sum of its loads becomes “Unmonitored loads”. Without a sensor the UPS power is the sum of its loads. The inverter box shows LOAD + UPS; if the home has no sensor of its own I compute it by subtracting the UPS.", "Utenze UPS ({0}/{1})": "UPS loads ({0}/{1})", "+ Aggiungi utenza UPS": "+ Add UPS load", "Uscita UPS (backup)": "UPS output (backup)", "Da {0} % fino a (%)": "From {0} % up to (%)", "+ Aggiungi fascia": "+ Add band", "Personalizza colori, nomi e soglie": "Customize colors, names and thresholds", "La metà superiore del bordo di ogni cerchio MPPT diventa un indicatore: rendimento = potenza attuale ÷ potenza di picco dell'MPPT (Wp, nel campo dell'MPPT). Le fasce restano visibili tenui e si accendono fino al rendimento attuale, ognuna col suo colore; la percentuale è scritta nel cerchio.": "The upper half of the border of each MPPT circle becomes a gauge: yield = current power ÷ peak power of the MPPT (Wp, in the MPPT's field). The bands stay faintly visible and light up up to the current yield, each in its own color; the percentage is written in the circle.", "Mostra il bordo a fasce sui cerchi MPPT": "Show the banded border on the MPPT circles", "Numero di fasce": "Number of bands", "4 fasce (predefinite)": "4 bands (default)", "3 fasce": "3 bands", "5 fasce": "5 bands", "Inverter trifase: uscita e zone": "Three-phase inverter: output and zones", "Un solo inverter trifase: ogni fase d'uscita (L1, L2, L3) alimenta una zona con le sue utenze; i carichi trifase prendono tutte e tre le fasi. Solare, batteria e rete sono nella sezione «Fonti e casa».": "A single three-phase inverter: each output phase (L1, L2, L3) feeds a zone with its loads; three-phase loads take all three phases. Solar, battery and grid are in the “Sources and home” section.", "Uscita inverter (opzionale)": "Inverter output (optional)", "Potenza totale in uscita (W o kW)": "Total output power (W or kW)", "Potenza in uscita L{0} (W o kW)": "Output power L{0} (W or kW)", "Senza sensori l'uscita di ogni fase è la sua zona più la quota dei carichi trifase.": "Without sensors the output of each phase is its zone plus the share of the three-phase loads.", "Zona {0} · fase L{0}": "Zone {0} · phase L{0}", "Consumo della zona (W o kW, opzionale: se vuoto sommo le utenze)": "Zone consumption (W or kW, optional: if empty I add up the loads)", "Carichi sull'uscita trifase dell'inverter (prendono L1, L2 e L3).": "Loads on the inverter's three-phase output (they take L1, L2 and L3).", "Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Rule: if you set both the total and the single phases, the card uses the phases (more precise). Power: without sensors I add up the loads below. Energy of a phase: if its meter is missing I derive it from the total energy meter; if that is missing too I estimate it from the power.", "Inverter trifase (3 zone, una per fase, + uscita trifase)": "Three-phase inverter (3 zones, one per phase, + three-phase output)", "Percentuale delle utenze sul totale dell'impianto (invece che sulla zona)": "Loads percentage on the whole system (instead of the zone)", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla zona)": "Unmonitored loads percentage on the whole system (instead of the zone)", "Percentuale delle utenze UPS riferita a": "UPS loads percentage relative to", "Sola linea UPS dell'inverter": "The inverter's UPS line only", "Tutte le uscite UPS": "All UPS outputs", "Totale dell'impianto di casa": "Whole home system", "Uscita UPS": "UPS output", "Fasce di rendimento MPPT": "MPPT yield bands", "Inverter FV {0}": "PV inverter {0}", "UPS": "UPS", "Su cosa calcolare le percentuali mostrate.": "What the shown percentages are calculated on.", "Su cosa calcolare le percentuali mostrate. Il ramo LOAD (Casa) comprende la sua quota dei carichi trifase.": "What the shown percentages are calculated on. The LOAD branch (Home) includes its share of the three-phase loads.", "Su cosa calcolare le percentuali mostrate. Ogni zona comprende la sua quota dei carichi trifase.": "What the shown percentages are calculated on. Each zone includes its share of the three-phase loads.", "Percentuale delle utenze LOAD (Casa) riferita a": "LOAD (Home) loads percentage relative to", "Percentuale dei carichi trifase riferita a": "Three-phase loads percentage relative to", "Percentuale dei non monitorati LOAD (Casa) riferita a": "LOAD (Home) unmonitored percentage relative to", "Percentuale dei non monitorati UPS riferita a": "UPS unmonitored percentage relative to", "Percentuale delle utenze riferita a": "Loads percentage relative to", "Percentuale dei non monitorati riferita a": "Unmonitored percentage relative to", "Solo il ramo LOAD dell'inverter": "The inverter's LOAD branch only", "Tutti i rami LOAD": "All LOAD branches", "Ramo LOAD + linea UPS dello stesso inverter": "LOAD branch + UPS line of the same inverter", "Tutti i rami LOAD + tutte le linee UPS": "All LOAD branches + all UPS lines", "Solo la linea UPS dell'inverter": "The inverter's UPS line only", "Tutte le linee UPS": "All UPS lines", "Linea UPS + ramo LOAD dello stesso inverter": "UPS line + LOAD branch of the same inverter", "Tutte le linee UPS + tutti i rami LOAD": "All UPS lines + all LOAD branches", "Solo il ramo LOAD (Casa)": "The LOAD branch (Home) only", "Ramo LOAD + uscita UPS": "LOAD branch + UPS output", "Solo l'uscita UPS": "The UPS output only", "Uscita UPS + ramo LOAD": "UPS output + LOAD branch", "Solo la zona": "The zone only", "Tutte le zone": "All zones"},
  es: {"STIMATA": "ESTIMADA", "Calcolata in automatico: modificala per inserire l'importo reale.": "Calculada automáticamente: edítala para introducir el importe real.", "STIMATA: calcolata in automatico con i tuoi prezzi. Per l'importo reale modificala nell'editor (Costi e bolletta).": "ESTIMADA: calculada automáticamente con tus precios. Para el importe real, edítala en el editor (Costes y factura).", "A fine periodo la bolletta viene aggiunta da sola come STIMATA; quando vuoi, modificala con l'importo reale.": "Al final del periodo la factura se añade sola como ESTIMADA; cuando quieras, edítala con el importe real.", "Automatica (come Home Assistant)": "Automático (igual que Home Assistant)", "Fulmine": "Rayo", "Ventola": "Ventilador", "Lavatrice": "Lavadora", "Cucina": "Cocina", "Computer": "Ordenador", "Presa": "Enchufe", "Televisore": "Televisor", "Auto": "Coche", "Luce": "Luz", "Caldaia": "Caldera", "Clima": "Clima", "Acqua": "Agua", "Pompa": "Bomba", "Stufa": "Estufa", "Inverter": "Inversor", "Casa": "Casa", "Contatore": "Contador", "Configurazione mancante": "Falta la configuración", "Elemento": "Elemento", "Chiudi": "Cerrar", "Solare": "Solar", "Batteria": "Batería", "Batteria {0}": "Batería {0}", "Storico {0}": "Histórico {0}", "Sottocarico": "Subcarga", "Sottocarichi": "Subcargas", "Sottocarichi {0}": "Subcargas {0}", "UTENZA": "CARGA", "Inverter {0}": "Inversor {0}", "TOCCA PER LO STORICO": "TOCA PARA EL HISTÓRICO", "{0} · SOTTOCARICHI": "{0} · SUBCARGAS", "{0} SOTTOCARICO": "{0} SUBCARGA", "{0} SOTTOCARICHI": "{0} SUBCARGAS", "Carichi non monitorati {0}": "Cargas no monitorizadas {0}", "Carichi non monitorati": "Cargas no monitorizadas", "Impostazioni {0}": "Ajustes {0}", "IN {0}": "ENT {0}", "IMPOSTAZIONI": "AJUSTES", "Impostazioni inverter": "Ajustes del inversor", "OUT {0}": "SAL {0}", "IMPOSTA": "AJUSTAR", "BATTERIA PIENA": "BATERÍA LLENA", "PIENA TRA {0}": "LLENA EN {0}", "SOTTO IL {0} %": "BAJO EL {0} %", "{0} % TRA {1}": "{0} % EN {1}", "{0} carica": "{0} carga", "{0} potenza": "{0} potencia", "Rete": "Red", "INVERTER": "INVERSOR", "IN": "ENT", "CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE": "CADENA ENERGÉTICA · FUENTES › INVERSOR › CASA › CARGAS", "Apri l'editor della card e collega le entità: fonti, utenze, indicatori, inverter e storico.": "Abre el editor de la tarjeta y enlaza las entidades: fuentes, cargas, indicadores, inversores e histórico.", "SOLARE": "SOLAR", "RETE": "RED", "BATTERIA": "BATERÍA", "TRIFASE": "TRIFÁSICA", "Rete Enel": "Red eléctrica", "INVERTER {0}": "INVERSOR {0}", "Fase L{0}": "Fase L{0}", "Casa {0}": "Casa {0}", "RETE TRIFASE": "RED TRIFÁSICA", "{0} INVERTER": "{0} INVERSORES", "{0} INVERTER · {0} CASE CON LE LORO UTENZE": "{0} INVERSORES · {0} CASAS CON SUS CARGAS", "Dettaglio batterie": "Detalle de baterías", "BATTERIE": "BATERÍAS", "IN CARICA": "CARGANDO", "IN SCARICA": "DESCARGANDO", "FERMA": "EN REPOSO", "BATTERIE · TOTALE": "BATERÍAS · TOTAL", "{0} batteria, una per inverter": "{0} batería, una por inversor", "{0} batterie, una per inverter": "{0} baterías, una por inversor", "IN EQUILIBRIO": "EN EQUILIBRIO", "POTENZA NETTA": "POTENCIA NETA", "CARICA MEDIA": "CARGA MEDIA", "ENTRA · {0} batt.": "CARGAN · {0} bat.", "ESCE · {0} batt.": "DESCARGAN · {0} bat.", "INDICATORI": "INDICADORES", "Carico lo storico…": "Cargando el histórico…", "Nessun dato nel periodo": "Sin datos en el periodo", "MIN": "MÍN", "MEDIA": "MEDIA", "MAX": "MÁX", "non disp.": "n/d", "POTENZA": "POTENCIA", "TENSIONE": "TENSIÓN", "CORRENTE": "CORRIENTE", "PRELIEVO DALLA RETE": "CONSUMO DE LA RED", "IMMISSIONE IN RETE": "INYECCIÓN A LA RED", "INGRESSO SOLARE": "ENTRADA SOLAR", "SOC AUTO": "SOC COCHE", "SOGLIE": "UMBRALES", "Chiudi storico": "Cerrar histórico", "STORICO": "HISTÓRICO", "Aggiungi le serie del grafico dall'editor.": "Añade las series del gráfico desde el editor.", "PASSWORD PER MODIFICARE LE IMPOSTAZIONI": "CONTRASEÑA PARA CAMBIAR LOS AJUSTES", "PASSWORD PER COMANDARE GLI INTERRUTTORI": "CONTRASEÑA PARA ACCIONAR LOS INTERRUPTORES", "Annulla": "Cancelar", "Cancella": "Borrar", "PASSWORD ERRATA": "CONTRASEÑA INCORRECTA", "SBLOCCATO · SI RIBLOCCA TRA {0} s": "DESBLOQUEADO · SE BLOQUEA EN {0} s", "BLOCCA": "BLOQUEAR", "IMPOSTAZIONI E INTERRUTTORI PROTETTI DA PASSWORD": "AJUSTES E INTERRUPTORES PROTEGIDOS CON CONTRASEÑA", "Diminuisci": "Disminuir", "Aumenta": "Aumentar", "Sblocca con password per modificare": "Desbloquea con contraseña para modificar", "NON DISPONIBILE": "NO DISPONIBLE", "ATTIVO": "ACTIVO", "SPENTO": "APAGADO", "Inverter FV": "Inversor FV", "Aggiungi impostazioni, interruttori e letture dall'editor.": "Añade ajustes, interruptores y lecturas desde el editor.", "INVERTER · IMPOSTAZIONI": "INVERSOR · AJUSTES", "ONLINE": "EN LÍNEA", "OFFLINE": "SIN CONEXIÓN", "dominio.nome_entita": "dominio.nombre_entidad", "↑ Su": "↑ Subir", "↓ Giù": "↓ Bajar", "Elimina": "Eliminar", "da configurare": "por configurar", "Potenza del sottocarico (W o kW)": "Potencia de la subcarga (W o kW)", "Nome": "Nombre", "Sottocarichi ({0}/{1})": "Subcargas ({0}/{1})", "Dettagliano questa utenza: sul quadrato appare un pulsante che apre l'elenco dei sottocarichi con il loro storico.": "Detallan esta carga: en el recuadro aparece un botón que abre la lista de subcargas con su histórico.", "+ Aggiungi sottocarico": "+ Añadir subcarga", "Potenza prodotta (W o kW) — con il secondo MPPT compilato è quella dell'MPPT 1": "Potencia producida (W o kW) — con el segundo MPPT rellenado es la del MPPT 1", "Testo sotto il valore": "Texto bajo el valor", "Tensione di stringa (V, opzionale: appare nel grafico)": "Tensión de string (V, opcional: aparece en el gráfico)", "Corrente di stringa (A, opzionale: se vuota la calcolo da potenza / tensione)": "Corriente de string (A, opcional: si está vacía se calcula con potencia / tensión)", "Potenza dell'MPPT {0} (W o kW)": "Potencia del MPPT {0} (W o kW)", "Tensione di stringa (V, opzionale)": "Tensión de string (V, opcional)", "Corrente di stringa (A, opzionale)": "Corriente de string (A, opcional)", "Con più MPPT la card mostra i cerchi affiancati che si uniscono in una sola linea verso l'inverter; il totale solare è la somma (fino a 4 MPPT).": "Con varios MPPT la tarjeta muestra los círculos en paralelo que se unen en una sola línea hacia el inversor; el total solar es la suma (hasta 4 MPPT).", "Potenza prelevata dalla rete (W o kW)": "Potencia tomada de la red (W o kW)", "Tensione di rete (opzionale)": "Tensión de red (opcional)", "Frequenza di rete in Hz (opzionale, mostrata nel riquadro inverter)": "Frecuencia de red en Hz (opcional, se muestra en el recuadro del inversor)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario). L'immissione in rete è negativa e il grafico la mostra sotto lo zero.": "Potencia positiva = consumo de la red (desmarca si tu sensor funciona al revés). La inyección a la red es negativa y el gráfico la muestra bajo cero.", "Potenza della batteria (W o kW)": "Potencia de la batería (W o kW)", "Carica della batteria (%)": "Carga de la batería (%)", "Batteria 1": "Batería 1", "Capacità totale del pacco (kWh)": "Capacidad total del pack (kWh)", "es. 10,24": "p. ej. 10,24", "Carica residua desiderata (%)": "Carga residual deseada (%)", "La capacità è quella di tutto il pacco (somma delle batterie). Con la capacità impostata compare il tempo stimato: in carica, quanto manca al 100 %; in scarica, quanto resta prima della carica residua desiderata.": "La capacidad es la de todo el pack (suma de las baterías). Con la capacidad indicada aparece el tiempo estimado: al cargar, lo que falta para el 100 %; al descargar, lo que queda antes de la carga residual deseada.", "Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)": "Potencia positiva = cargando (desmarca si tu sensor funciona al revés)", "Potenza della batteria 2 (W o kW)": "Potencia de la batería 2 (W o kW)", "Carica della batteria 2 (%)": "Carga de la batería 2 (%)", "Batteria 2": "Batería 2", "Se compilata, la card mostra due cerchi batteria affiancati. Se lasci vuoto ne mostra uno solo.": "Si se rellena, la tarjeta muestra dos círculos de batería en paralelo. Si se deja vacía muestra solo uno.", "Batteria 2 (opzionale)": "Batería 2 (opcional)", "Consumo della casa (opzionale: se vuoto lo calcolo dai flussi)": "Consumo de la casa (opcional: si está vacío se calcula con los flujos)", "Potenza dell'utenza (W o kW)": "Potencia de la carga (W o kW)", "Icona": "Icono", "Testo sotto il nome (opzionale)": "Texto bajo el nombre (opcional)", "es. CLIMA": "p. ej. CLIMA", "…oppure entità da mostrare sotto il nome (es. umidità)": "…o entidad a mostrar bajo el nombre (p. ej. humedad)", "Carica dell'auto in % (per auto / wallbox, opzionale: appare sopra e nel grafico)": "Carga del coche en % (para coche / wallbox, opcional: aparece arriba y en el gráfico)", "Da questo valore in su": "Desde este valor en adelante", "Colore": "Color", "Entità": "Entidad", "Unità (vuoto = quella dell'entità)": "Unidad (vacío = la de la entidad)", "Minimo della barra": "Mínimo de la barra", "Massimo della barra": "Máximo de la barra", "Decimali": "Decimales", "auto": "auto", "Colori e soglie": "Colores y umbrales", "Colore di base (sotto la prima soglia)": "Color base (bajo el primer umbral)", "Nessuna soglia: l'indicatore resta sempre del colore di base.": "Sin umbrales: el indicador mantiene siempre el color base.", "+ Aggiungi soglia": "+ Añadir umbral", "Disattiva le soglie di questo indicatore (le righe restano salvate)": "Desactivar los umbrales de este indicador (las filas se conservan)", "Ogni soglia vale «da questo valore in su». Le soglie si possono mettere in qualsiasi ordine e quante ne vuoi.": "Cada umbral significa «desde este valor en adelante». Los umbrales pueden ir en cualquier orden y puedes poner los que quieras.", "Entità (select o number)": "Entidad (select o number)", "Aspetto (per le select)": "Aspecto (para los select)", "Automatico (3 opzioni o meno: pulsanti, altrimenti elenco)": "Automático (3 opciones o menos: botones; si no, lista)", "Pulsanti": "Botones", "Elenco a discesa": "Lista desplegable", "Entità (W o kW)": "Entidad (W o kW)", "MPPT {0} (opzionale)": "MPPT {0} (opcional)", "MPPT {0}": "MPPT {0}", "Potenza (W o kW)": "Potencia (W o kW)", "Carica dell'auto in % (per auto / wallbox, opzionale)": "Carga del coche en % (para coche / wallbox, opcional)", "Fase di rete": "Fase de red", "Potenza della fase (W o kW)": "Potencia de la fase (W o kW)", "Tensione della fase (opzionale)": "Tensión de la fase (opcional)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario: l'immissione in rete diventa negativa nel grafico)": "Potencia positiva = consumo de la red (desmarca si tu sensor funciona al revés: la inyección a la red pasa a ser negativa en el gráfico)", "Solare (MPPT)": "Solar (MPPT)", "Capacità (kWh)": "Capacidad (kWh)", "es. 5,12": "p. ej. 5,12", "Utenze ({0}/{1})": "Cargas ({0}/{1})", "+ Aggiungi utenza": "+ Añadir carga", "Impostazioni inverter (popup dell'inverter)": "Ajustes del inversor (ventana del inversor)", "Titolo": "Título", "Se compili almeno un campo, il riquadro dell'inverter diventa cliccabile e apre queste impostazioni. La password è quella della sezione «Inverter».": "Si rellenas al menos un campo, el recuadro del inversor se vuelve pulsable y abre estos ajustes. La contraseña es la de la sección «Inversor».", "Impostazioni (select / number)": "Ajustes (select / number)", "+ Aggiungi impostazione": "+ Añadir ajuste", "Interruttori": "Interruptores", "+ Aggiungi interruttore": "+ Añadir interruptor", "Letture": "Lecturas", "+ Aggiungi lettura": "+ Añadir lectura", "Lingua": "Idioma", "Fotovoltaico": "Fotovoltaica", "Sopra il titolo": "Sobre el título", "ENERGIA": "ENERGÍA", "Modalità": "Modo", "Singolo inverter": "Inversor único", "Multi inverter (fino a 3, uno per fase)": "Multi inversor (hasta 3, uno por fase)", "Multi inverter: ogni inverter ha la sua fase di rete, i suoi MPPT, la sua batteria e le sue utenze. La sezione «Rete» resta quella della rete totale (se vuota la calcolo sommando le fasi).": "Multi inversor: cada inversor tiene su fase de red, sus MPPT, su batería y sus cargas. La sección «Red» sigue siendo la de la red total (si está vacía se calcula sumando las fases).", "Batteria unica collegata a più inverter: la capacità totale e la carica residua desiderata si impostano solo nel primo inverter (per i tempi di carica/scarica uso quella capacità; le potenze le sommo da tutti gli inverter)": "Batería única conectada a varios inversores: la capacidad total y la carga residual deseada se indican solo en el primer inversor (para los tiempos de carga/descarga se usa esa capacidad; las potencias se suman de todos los inversores)", "Generale": "General", "Fonti e casa": "Fuentes y casa", "Nessuna utenza. Ne puoi aggiungere fino a {0}: ognuna ha la sua linea animata e la sua quota sul consumo.": "Ninguna carga. Puedes añadir hasta {0}: cada una tiene su línea animada y su cuota del consumo.", "Inverter ({0}/{1})": "Inversores ({0}/{1})", "Nessun inverter. Aggiungine fino a {0} (uno per fase).": "Ningún inversor. Añade hasta {0} (uno por fase).", "+ Aggiungi inverter": "+ Añadir inversor", "Indicatori ({0}/{1})": "Indicadores ({0}/{1})", "Aspetto": "Aspecto", "Anello": "Anillo", "Tessere con barra": "Mosaicos con barra", "Barra a soglie visibili": "Barra con umbrales visibles", "Anello a soglie visibili": "Anillo con umbrales visibles", "Nessun indicatore. Ne puoi aggiungere fino a {0} (3 file da 6 su schermo largo). Toccandoli la card mostra lo storico a 24 ore e 7 giorni.": "Ningún indicador. Puedes añadir hasta {0} (3 filas de 6 en pantalla ancha). Al tocarlos la tarjeta muestra el histórico de 24 horas y 7 días.", "+ Aggiungi indicatore": "+ Añadir indicador", "Titolo delle letture": "Título de las lecturas", "Letture (Inverter FV)": "Lecturas (inversor FV)", "Password": "Contraseña", "Proteggi con password": "Proteger con contraseña", "Password (solo cifre)": "Contraseña (solo cifras)", "Si riblocca dopo (secondi)": "Se bloquea de nuevo tras (segundos)", "Proteggi le impostazioni": "Proteger los ajustes", "Proteggi gli interruttori": "Proteger los interruptores", "Una sola password sblocca tutto per il tempo indicato. Serve a evitare i tocchi involontari: la password resta scritta nella configurazione della plancia, quindi non è una protezione di sicurezza.": "Una sola contraseña lo desbloquea todo durante el tiempo indicado. Sirve para evitar toques accidentales: la contraseña queda escrita en la configuración del panel, así que no es una protección de seguridad.", "Inverter: impostazioni, interruttori, letture": "Inversor: ajustes, interruptores, lecturas", "STORICO POTENZE": "HISTÓRICO DE POTENCIAS", "Altezza del grafico (px)": "Altura del gráfico (px)", "Stile": "Estilo", "Linee": "Líneas", "Linee con area": "Líneas con área", "Intervalli selezionabili": "Intervalos seleccionables", "Serie ({0}/{1})": "Series ({0}/{1})", "+ Aggiungi serie": "+ Añadir serie", "Storico potenze": "Histórico de potencias", "Versione installata": "Versión instalada", "Se dopo un aggiornamento qui vedi ancora il numero vecchio, la pagina sta usando il file in cache: controlla che la risorsa punti al file nuovo e ricarica.": "Si tras una actualización sigues viendo aquí el número antiguo, la página está usando el archivo en caché: comprueba que el recurso apunte al archivo nuevo y recarga.", "Informazioni": "Información", "24 H": "24 H", "7 G": "7 D", "30 G": "30 D", "24 ore": "24 horas", "7 giorni": "7 días", "30 giorni": "30 días", "Secondo MPPT (opzionale)": "Segundo MPPT (opcional)", "Terzo MPPT (opzionale)": "Tercer MPPT (opcional)", "Quarto MPPT (opzionale)": "Cuarto MPPT (opcional)", "QUOTA SUL CONSUMO": "PARTE DEL CONSUMO", "IMPOSTAZIONI INVERTER": "AJUSTES DEL INVERSOR", "ULTIME 24 ORE": "ÚLTIMAS 24 HORAS", "ULTIMI 7 GIORNI": "ÚLTIMOS 7 DÍAS", "ULTIMI 30 GIORNI": "ÚLTIMOS 30 DÍAS", "ENERGIA CONSUMATA": "ENERGÍA CONSUMIDA", "ENERGIA PRODOTTA": "ENERGÍA PRODUCIDA", "ENERGIA PRELEVATA": "ENERGÍA TOMADA DE LA RED", "ENERGIA BATTERIA · ENTRATA E USCITA": "ENERGÍA DE LA BATERÍA · ENTRADA Y SALIDA", "ENERGIA DELLA RETE · PRELIEVO E IMMISSIONE": "ENERGÍA DE LA RED · CONSUMO E INYECCIÓN", "rispetto a ieri": "respecto a ayer", "rispetto alla settimana prima": "respecto a la semana anterior", "rispetto al mese prima": "respecto al mes anterior", "rispetto all'anno prima": "respecto al año anterior", "PRELEVATA": "TOMADA", "IMMESSA": "INYECTADA", "Caricamento…": "Cargando…", "Impossibile leggere le statistiche di energia": "No se pudieron leer las estadísticas de energía", "Nessun dato di energia in questo periodo": "No hay datos de energía en este periodo", "Tocca una barra per il dettaglio": "Toca una barra para ver el detalle", "SALDO": "SALDO", "MEDIA / ORA": "MEDIA / HORA", "MEDIA / MESE": "MEDIA / MES", "MEDIA / GIORNO": "MEDIA / DÍA", "PICCO": "PICO", "MINIMO": "MÍNIMO", "GIORNO": "DÍA", "SETTIMANA": "SEMANA", "MESE": "MES", "ANNO": "AÑO", "OGGI": "HOY", "Periodo precedente": "Periodo anterior", "Periodo successivo": "Periodo siguiente", "Scegli la data": "Elige la fecha", "Energia consumata: contatore in kWh (opzionale)": "Energía consumida: contador en kWh (opcional)", "Energia prodotta: contatore in kWh (opzionale)": "Energía producida: contador en kWh (opcional)", "Energia prelevata dalla rete: contatore in kWh (opzionale)": "Energía tomada de la red: contador en kWh (opcional)", "Energia immessa in rete: contatore in kWh (opzionale)": "Energía inyectada a la red: contador en kWh (opcional)", "Energia in carica: contatore in kWh (opzionale)": "Energía en carga: contador en kWh (opcional)", "Energia in scarica: contatore in kWh (opzionale)": "Energía en descarga: contador en kWh (opcional)", "I contatori di energia (kWh) devono essere sensori con totale che cresce (state_class total_increasing o total), registrati da Home Assistant. Con un contatore configurato, il popup mostra l'energia per giorno, settimana, mese e anno.": "Los contadores de energía (kWh) deben ser sensores con un total que solo crece (state_class total_increasing o total), registrados por Home Assistant. Con un contador configurado, la ventana muestra la energía por día, semana, mes y año.", "MPPT · ENERGIA TOTALE": "MPPT · ENERGÍA TOTAL", "SOMMA DEGLI {0} MPPT": "SUMA DE LOS {0} MPPT", "BATTERIE · ENERGIA TOTALE": "BATERÍAS · ENERGÍA TOTAL", "SOMMA DELLE 2 BATTERIE": "SUMA DE LAS 2 BATERÍAS", "Energia totale MPPT": "Energía total MPPT", "Energia totale batterie": "Energía total baterías", "Energia prodotta totale di tutti gli MPPT: contatore in kWh (opzionale, con 2 o più MPPT)": "Energía total producida por todos los MPPT: contador en kWh (opcional, con 2 o más MPPT)", "Energia in carica totale delle due batterie: contatore in kWh (opzionale)": "Energía total de carga de las dos baterías: contador en kWh (opcional)", "Energia in scarica totale delle due batterie: contatore in kWh (opzionale)": "Energía total de descarga de las dos baterías: contador en kWh (opcional)", "Se hai un solo contatore che somma tutti gli MPPT, mettilo qui: sul punto dove le linee si uniscono compare un pallino che apre l'energia per giorno, settimana, mese e anno. Con un solo MPPT usa il campo qui sopra.": "Si tienes un solo contador que suma todos los MPPT, ponlo aquí: en el punto donde se unen las líneas aparece un puntito que abre la energía por día, semana, mes y año. Con un solo MPPT usa el campo de arriba.", "Se hai un solo contatore che somma le due batterie, mettilo nei due campi «totale»: sul punto dove le linee delle batterie si uniscono compare un pallino che apre l'energia entrata e uscita. Con una sola batteria usa i campi della Batteria 1.": "Si tienes un solo contador que suma las dos baterías, ponlo en los dos campos «total»: en el punto donde se unen las líneas de las baterías aparece un puntito que abre la energía de entrada y salida. Con una sola batería usa los campos de la Batería 1.", "AUTO {0}": "COCHE {0}", "Nome del SOC 1 (es. Renault 5)": "Nombre del SOC 1 (p. ej. Renault 5)", "Carica della seconda auto in % (opzionale)": "Carga del segundo coche en % (opcional)", "Nome del SOC 2": "Nombre del SOC 2", "Carica della terza auto in % (opzionale)": "Carga del tercer coche en % (opcional)", "Nome del SOC 3": "Nombre del SOC 3", "Con più di un SOC il popup mostra una scheda per ciascuno (con il nome che scegli) e sulla tile i valori si alternano ogni 5 secondi con la dicitura AUTO 1, AUTO 2, AUTO 3.": "Con más de un SOC el popup muestra una pestaña para cada uno (con el nombre que elijas) y en la tarjeta los valores se alternan cada 5 segundos con la indicación COCHE 1, COCHE 2, COCHE 3.", "SPEGNI": "APAGAR", "ACCENDI": "ENCENDER", "AVVIA": "INICIAR", "ACCESO": "ENCENDIDO", "INVIO COMANDO…": "ENVIANDO COMANDO…", "Pulsante di comando nel popup": "Botón de control en el popup", "Entità da comandare (opzionale)": "Entidad a controlar (opcional)", "Nome del pulsante": "Nombre del botón", "Nome del pulsante quando è attivo": "Nombre del botón cuando está activo", "Nel popup di questa utenza compare un pulsante per accendere o spegnere l'entità scelta (switch, luce, ecc.). Con button, input_button, script e scene il pulsante la avvia soltanto.": "El popup de este consumo muestra un botón para encender o apagar la entidad elegida (switch, luz, etc.). Con button, input_button, script y scene el botón solo la inicia.", "Entità non disponibile o non valida": "Entidad no disponible o no válida", "AGGIORNATO {0}": "ACTUALIZADO {0}", "{0} s fa": "hace {0} s", "{0} min fa": "hace {0} min", "{0} h {1} min fa": "hace {0} h {1} min", "Allerta entità": "Alerta de entidad", "MPPT": "MPPT", "Casa e utenze": "Casa y consumos", "Mostra un triangolo giallo sul cerchio o riquadro dell'entità quando Home Assistant la segnala non disponibile (unavailable), sconosciuta (unknown), vuota o inesistente. Scegli le sezioni da controllare.": "Muestra un triángulo amarillo en el círculo o recuadro de la entidad cuando Home Assistant la indica como no disponible, desconocida, vacía o inexistente. Elige las secciones a controlar.", "+ Aggiungi bolletta": "+ Añadir factura", "+ Aggiungi fascia oraria": "+ Añadir franja horaria", "A fasce": "Por franjas", "A fine periodo, a questo ritmo:": "Al final del periodo, a este ritmo:", "Accisa": "Impuesto especial", "Accisa (€/kWh)": "Impuesto especial (€/kWh)", "Al (escluso)": "Hasta (excluido)", "Alle ore": "Hasta la hora", "Altre voci": "Otros conceptos", "Apri bollette": "Abrir facturas", "BOLLETTA": "FACTURA", "BOLLETTE": "FACTURAS", "Bimestrale": "Bimestral", "Biorario": "Bihorario", "COSTO MEDIO": "COSTE MEDIO", "Calcolo bolletta": "Cálculo de la factura", "Canone TV": "Canon de TV", "Canone TV (€/mese)": "Canon de TV (€/mes)", "Canone TV (€/anno, 10 rate gen–ott)": "Canon de TV (€/año, 10 cuotas ene–oct)", "Costi e bolletta": "Costes y factura", "Dal": "Desde", "Dalle ore": "Desde la hora", "Data di partenza del calcolo (inizio di un periodo di fatturazione)": "Fecha de inicio del cálculo (inicio de un periodo de facturación)", "Domenica e festivi": "Domingo y festivos", "ENERGIA IMMESSA IN RETE": "ENERGÍA INYECTADA A LA RED", "Energia": "Energía", "Energia (kWh)": "Energía (kWh)", "F23": "F23", "Fascia": "Franja", "Fatturazione": "Facturación", "GIORNO {0}/{1}": "DÍA {0}/{1}", "Giorni": "Días", "Giorno": "Día", "IMMESSI OGGI": "INYECTADOS HOY", "IVA (%)": "IVA (%)", "IVA {0} %": "IVA {0} %", "Imposta il prezzo nell'editor": "Indica el precio en el editor", "Lun–Sab": "Lun–Sáb", "Lun–Ven": "Lun–Vie", "Massimo {0} bollette (un anno).": "Máximo {0} facturas (un año).", "Mensile": "Mensual", "Mostra il calcolo della bolletta": "Mostrar el cálculo de la factura", "Mostra ricavo energia immessa": "Mostrar ingresos por energía inyectada", "Nessuna bolletta nello storico. Aggiungile dall'editor della card (Costi e bolletta).": "No hay facturas en el historial. Añádelas desde el editor de la tarjeta (Costes y factura).", "Notte e festivi": "Noche y festivos", "Orari": "Horarios", "Orari delle fasce": "Horarios de las franjas", "Orari interi (0–24). Quello che non rientra nelle fasce indicate va all'ultima fascia: {0}. I festivi nazionali contano come domenica.": "Horas enteras (0–24). Lo que no entra en las franjas indicadas va a la última franja: {0}. Los festivos nacionales cuentan como domingo.", "PRELIEVO PER FASE": "CONSUMO POR FASE", "PROSSIMA BOLLETTA · STIMA IN TEMPO REALE": "PRÓXIMA FACTURA · ESTIMACIÓN EN TIEMPO REAL", "Per la stima della bolletta scegli il contatore dell'energia prelevata della Rete (Fonti e casa).": "Para estimar la factura elige el contador de energía consumida de la Red (Fuentes y casa).", "Personalizzati": "Personalizados", "Potenza impegnata (kW)": "Potencia contratada (kW)", "Prezzi": "Precios", "Prezzo energia (€/kWh)": "Precio de la energía (€/kWh)", "Prezzo energia immessa in rete (€/kWh)": "Precio de la energía inyectada a la red (€/kWh)", "Prezzo fisso": "Precio fijo", "Prezzo {0} (€/kWh)": "Precio {0} (€/kWh)", "Quota fissa": "Cuota fija", "Quota fissa (€/mese)": "Cuota fija (€/mes)", "Quota potenza": "Cuota de potencia", "Quota potenza (€/kW al mese)": "Cuota de potencia (€/kW al mes)", "RICAVO": "INGRESOS", "Rete e oneri": "Red y cargos", "Rete e oneri (€/kWh)": "Red y cargos (€/kWh)", "Ricavo energia immessa": "Ingresos por energía inyectada", "STORICO · ULTIMI 12 MESI · {0} BOLLETTE": "HISTORIAL · ÚLTIMOS 12 MESES · {0} FACTURAS", "Sabato": "Sábado", "Serve il contatore dell'energia immessa nella Rete (Fonti e casa). Sotto il cerchio Rete compaiono i kWh immessi oggi e nel popup della Rete il ricavo.": "Necesita el contador de energía inyectada de la Red (Fuentes y casa). Bajo el círculo Red aparecen los kWh inyectados hoy y, en el popup de la Red, los ingresos.", "Serve il contatore dell'energia prelevata della Rete (Fonti e casa). Il ricavo dell'energia immessa non fa parte della bolletta.": "Necesita el contador de energía consumida de la Red (Fuentes y casa). Los ingresos por energía inyectada no forman parte de la factura.", "Standard (ARERA)": "Estándar (ARERA)", "Standard: F1 lun–ven 8–19; F2 lun–ven 7–8 e 19–23, sabato 7–23; F3 il resto (notte, domenica e festivi).": "Estándar: F1 lun–vie 8–19; F2 lun–vie 7–8 y 19–23, sábado 7–23; F3 el resto (noche, domingo y festivos).", "Standard: F1 lun–ven 8–19; F23 il resto (sera, notte, sabato, domenica e festivi).": "Estándar: F1 lun–vie 8–19; F23 el resto (tarde, noche, sábado, domingo y festivos).", "Standard: giorno lun–sab 7–23; notte e festivi il resto.": "Estándar: día lun–sáb 7–23; noche y festivos el resto.", "Storico bollette": "Historial de facturas", "TOTALE 12 MESI": "TOTAL 12 MESES", "Tipo di contratto": "Tipo de contrato", "Totale bolletta": "Total de la factura", "Totale da pagare": "Total a pagar", "Tutti i giorni": "Todos los días", "Valuta": "Moneda", "al giorno": "al día", "finora": "hasta ahora", "giorno {0} di {1}": "día {0} de {1}", "nel periodo": "en el periodo", "per kWh, tutto compreso": "por kWh, todo incluido", "prima bolletta dello storico": "primera factura del historial", "rispetto alla precedente": "respecto a la anterior", "{0} bollette": "{0} facturas", "CARICHI": "CARGAS", "Percentuale dei carichi sul totale delle uscite degli inverter (invece che sull'inverter che li alimenta)": "Porcentaje de las cargas sobre el total de las salidas de los inversores (en lugar del inversor que las alimenta)", "RESET": "RESTABLECER", "Pizzica per zoomare · doppio tocco = reset": "Pellizca para ampliar · doble toque = restablecer", "Trascina per ingrandire · doppio click = reset": "Arrastra para ampliar · doble clic = restablecer", "Trascina la barra per scorrere nel tempo.": "Arrastra la barra para desplazarte en el tiempo.", "Carichi trifase": "Cargas trifásicas", "CARICHI TRIFASE": "CARGAS TRIFÁSICAS", "CARICHI 3F": "CARGAS 3F", "Carico trifase": "Carga trifásica", "CARICO TRIFASE": "CARGA TRIFÁSICA", "Stimato: totale diviso 3": "Estimado: total dividido entre 3", "Totale: L1 + L2 + L3": "Total: L1 + L2 + L3", "Totale: sensore totale": "Total: sensor total", "Totale: somma dei carichi": "Total: suma de las cargas", "{0} carico alimentato da L1 + L2 + L3": "{0} carga alimentada por L1 + L2 + L3", "{0} carichi alimentati da L1 + L2 + L3": "{0} cargas alimentadas por L1 + L2 + L3", "Nessun carico trifase inserito": "Ninguna carga trifásica añadida", "TOTALE · {0} MPPT": "TOTAL · {0} MPPT", "SOMMA DEI 3 SENSORI L1 + L2 + L3": "SUMA DE LOS 3 SENSORES L1 + L2 + L3", "SENSORE TOTALE": "SENSOR TOTAL", "SOMMA DEI CARICHI INSERITI": "SUMA DE LAS CARGAS AÑADIDAS", "Grafico per fase non disponibile: imposta i 3 sensori di potenza L1 · L2 · L3 dei carichi trifase per vederlo.": "Gráfico por fase no disponible: configura los 3 sensores de potencia L1 · L2 · L3 de las cargas trifásicas para verlo.", "SENSORI L1 · L2 · L3 DEL CARICO": "SENSORES L1 · L2 · L3 DE LA CARGA", "SOLO SENSORE TOTALE · FASI STIMATE": "SOLO SENSOR TOTAL · FASES ESTIMADAS", "Grafici per fase non disponibili: imposta i sensori di potenza L1 · L2 · L3 di questo carico per vederli.": "Gráficos por fase no disponibles: configura los sensores de potencia L1 · L2 · L3 de esta carga para verlos.", "CARICHI · TOTALE": "CARGAS · TOTAL", "PER FASE: CASA + QUOTA CARICHI 3F": "POR FASE: CASA + CUOTA CARGAS 3F", "PER FASE: CASA 1 · CASA 2 · CASA 3": "POR FASE: CASA 1 · CASA 2 · CASA 3", "Per i grafici per fase servono i sensori Casa di tutti e 3 gli inverter.": "Los gráficos por fase necesitan los sensores Casa de los 3 inversores.", "QUOTA CARICHI 3F SU L{0}": "CUOTA CARGAS 3F EN L{0}", "FASE L{0}": "FASE L{0}", "INDIETRO": "ATRÁS", "Dettaglio fase L{0}": "Detalle fase L{0}", "POTENZA TOTALE": "POTENCIA TOTAL", "MASSIMO 24 ORE": "MÁXIMO 24 HORAS", "MASSIMO 7 GIORNI": "MÁXIMO 7 DÍAS", "ENERGIA 24 ORE": "ENERGÍA 24 HORAS", "ENERGIA 7 GIORNI": "ENERGÍA 7 DÍAS", "Nessun dato": "Sin datos", "CONTATORI L1 + L2 + L3": "CONTADORES L1 + L2 + L3", "DA CONTATORE": "DEL CONTADOR", "STIMATA DALLA POTENZA": "ESTIMADA A PARTIR DE LA POTENCIA", "RICAVATA DAL CONTATORE TOTALE": "OBTENIDA DEL CONTADOR TOTAL", "IN PARTE STIMATA DALLA POTENZA": "EN PARTE ESTIMADA A PARTIR DE LA POTENCIA", "CONTATORE CASA + 3F RICAVATA DAL TOTALE": "CONTADOR CASA + 3F OBTENIDA DEL TOTAL", "CONTATORI CASE + CARICHI 3F": "CONTADORES CASAS + CARGAS 3F", "CONTATORI DELLE 3 CASE": "CONTADORES DE LAS 3 CASAS", "CONTATORE CASA {0} + CONTATORE 3F L{0}": "CONTADOR CASA {0} + CONTADOR 3F L{0}", "CONTATORE CASA {0}": "CONTADOR CASA {0}", "Uscita inverter": "Salida del inversor", "Potenza in uscita dell'inverter (opzionale: se vuoto la calcolo dai flussi)": "Potencia de salida del inversor (opcional: si está vacío la calculo a partir de los flujos)", "Potenza L{0} (opzionale)": "Potencia L{0} (opcional)", "Energia L{0}: contatore in kWh (opzionale)": "Energía L{0}: contador en kWh (opcional)", "Carichi trifase ({0}/{1})": "Cargas trifásicas ({0}/{1})", "Carichi alimentati da tutte e 3 le fasi (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3): servono 3 inverter. Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Cargas alimentadas por las 3 fases (L1 = inversor 1, L2 = inversor 2, L3 = inversor 3): se necesitan 3 inversores. Regla: si configuras el total y las fases, la tarjeta usa las fases (cálculo más preciso). Potencia: sin sensores sumo las cargas de abajo. Energía de una fase: si falta su contador la obtengo del contador de energía total; si falta también ese la estimo a partir de la potencia.", "Potenza ed energia totali (opzionali)": "Potencia y energía totales (opcionales)", "Potenza totale (un sensore)": "Potencia total (un sensor)", "Energia totale: contatore in kWh (opzionale)": "Energía total: contador en kWh (opcional)", "Carichi ({0}/{1})": "Cargas ({0}/{1})", "Nessun carico trifase. Il cerchio compare anche senza carichi, se imposti il sensore totale o i 3 sensori di fase.": "Ninguna carga trifásica. El círculo aparece también sin cargas si configuras el sensor total o los 3 sensores de fase.", "+ Aggiungi carico trifase": "+ Añadir carga trifásica", "Potenza totale (W o kW)": "Potencia total (W o kW)", "Percentuale delle utenze sul totale dell'impianto (3 case + carichi trifase) invece che sulla casa a cui sono collegate": "Porcentaje de las cargas sobre el total de la instalación (3 casas + cargas trifásicas) en lugar de la casa a la que están conectadas", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla casa)": "Porcentaje de las cargas no monitorizadas sobre el total de la instalación (en lugar de la casa)", "Basso": "Bajo", "Medio": "Medio", "Buono": "Bueno", "Ottimo": "Excelente", "Molto basso": "Muy bajo", "RENDIMENTO {0} % DI {1}": "RENDIMIENTO {0} % DE {1}", "UPS {0}": "SAI {0}", "Zona {0}": "Zona {0}", "{0} carico · da L1 + L2 + L3": "{0} carga · de L1 + L2 + L3", "{0} carichi · da L1 + L2 + L3": "{0} cargas · de L1 + L2 + L3", "solo sensori L1 · L2 · L3": "solo sensores L1 · L2 · L3", "solo sensore totale": "solo sensor total", "USCITA UPS": "SALIDA SAI", "Rete Enel trifase": "Red trifásica", "non mon. {0} · {1} %": "no mon. {0} · {1} %", "Uscita trifase": "Salida trifásica", "INVERTER TRIFASE": "INVERSOR TRIFÁSICO", "Uscita per fase": "Salida por fase", "BARRA L1 · L2 · L3": "BARRA L1 · L2 · L3", "INVERTER TRIFASE · 3 ZONE (L1 · L2 · L3) + USCITA TRIFASE": "INVERSOR TRIFÁSICO · 3 ZONAS (L1 · L2 · L3) + SALIDA TRIFÁSICA", "Non monitorati · {0} %": "No monitorizadas · {0} %", "LOAD · INV. {0}": "LOAD · INV. {0}", "UPS · INV. {0}": "SAI · INV. {0}", "USCITA UPS (BACKUP)": "SALIDA SAI (RESPALDO)", "PER FASE: ZONA + QUOTA CARICHI 3F": "POR FASE: ZONA + CUOTA CARGAS 3F", "PER FASE: ZONA 1 · ZONA 2 · ZONA 3": "POR FASE: ZONA 1 · ZONA 2 · ZONA 3", "PER FASE: CASA + UPS + QUOTA CARICHI 3F": "POR FASE: CASA + SAI + CUOTA CARGAS 3F", "PER FASE: CASA + UPS DI OGNI INVERTER": "POR FASE: CASA + SAI DE CADA INVERSOR", "Per i grafici per fase servono i sensori di tutte e 3 le zone.": "Los gráficos por fase necesitan los sensores de las 3 zonas.", "Con l’uscita UPS serve anche il suo sensore.": "Con la salida SAI también hace falta su sensor.", "INVERTER TRIFASE · USCITA": "INVERSOR TRIFÁSICO · SALIDA", "SENSORI DI USCITA L1 · L2 · L3": "SENSORES DE SALIDA L1 · L2 · L3", "SENSORE DI USCITA TOTALE": "SENSOR DE SALIDA TOTAL", "Grafico per fase non disponibile: imposta i 3 sensori di uscita L1 · L2 · L3 dell'inverter per vederlo.": "Gráfico por fase no disponible: configura los 3 sensores de salida L1 · L2 · L3 del inversor para verlo.", "USCITA L{0}": "SALIDA L{0}", "USCITA": "SALIDA", "Potenza di picco delle stringhe di questo MPPT (Wp, opzionale: serve per il rendimento)": "Potencia pico de los strings de este MPPT (Wp, opcional: sirve para el rendimiento)", "Potenza di picco (Wp, opzionale: serve per il rendimento)": "Potencia pico (Wp, opcional: sirve para el rendimiento)", "es. 3200": "ej. 3200", "Fasi della rete (inverter trifase, opzionali)": "Fases de la red (inversor trifásico, opcionales)", "Potenza prelevata L{0} (W o kW)": "Potencia consumida L{0} (W o kW)", "Senza il sensore totale la potenza di rete è la somma delle 3 fasi.": "Sin el sensor total la potencia de red es la suma de las 3 fases.", "Scegli l'inverter: ognuno ha le sue impostazioni, i suoi interruttori e le sue letture. La password è una sola per tutti.": "Elige el inversor: cada uno tiene sus ajustes, sus interruptores y sus lecturas. La contraseña es una sola para todos.", "{0} voce": "{0} elemento", "{0} voci": "{0} elementos", "Il riquadro {0} è cliccabile e apre queste impostazioni.": "El recuadro {0} se puede pulsar y abre estos ajustes.", "Il riquadro {0} non è cliccabile: aggiungi almeno una voce con la sua entità.": "El recuadro {0} no se puede pulsar: añade al menos un elemento con su entidad.", "Abilita l'uscita UPS (backup) dell'inverter": "Activar la salida SAI (respaldo) del inversor", "Potenza dell'uscita UPS (W o kW)": "Potencia de la salida SAI (W o kW)", "Energia dell'uscita UPS: contatore in kWh (opzionale)": "Energía de la salida SAI: contador en kWh (opcional)", "La differenza tra il sensore dell'uscita UPS e la somma delle sue utenze diventa «Carichi non monitorati». Senza sensore la potenza UPS è la somma delle utenze. Il riquadro inverter mostra LOAD + UPS; se la casa non ha il suo sensore la calcolo togliendo l'UPS.": "La diferencia entre el sensor de la salida SAI y la suma de sus cargas se convierte en «Cargas no monitorizadas». Sin sensor, la potencia SAI es la suma de las cargas. El recuadro del inversor muestra LOAD + SAI; si la casa no tiene su sensor la calculo restando el SAI.", "Utenze UPS ({0}/{1})": "Cargas SAI ({0}/{1})", "+ Aggiungi utenza UPS": "+ Añadir carga SAI", "Uscita UPS (backup)": "Salida SAI (respaldo)", "Da {0} % fino a (%)": "De {0} % hasta (%)", "+ Aggiungi fascia": "+ Añadir franja", "Personalizza colori, nomi e soglie": "Personalizar colores, nombres y umbrales", "La metà superiore del bordo di ogni cerchio MPPT diventa un indicatore: rendimento = potenza attuale ÷ potenza di picco dell'MPPT (Wp, nel campo dell'MPPT). Le fasce restano visibili tenui e si accendono fino al rendimento attuale, ognuna col suo colore; la percentuale è scritta nel cerchio.": "La mitad superior del borde de cada círculo MPPT se convierte en un indicador: rendimiento = potencia actual ÷ potencia pico del MPPT (Wp, en el campo del MPPT). Las franjas quedan visibles tenues y se encienden hasta el rendimiento actual, cada una con su color; el porcentaje aparece en el círculo.", "Mostra il bordo a fasce sui cerchi MPPT": "Mostrar el borde por franjas en los círculos MPPT", "Numero di fasce": "Número de franjas", "4 fasce (predefinite)": "4 franjas (predeterminadas)", "3 fasce": "3 franjas", "5 fasce": "5 franjas", "Inverter trifase: uscita e zone": "Inversor trifásico: salida y zonas", "Un solo inverter trifase: ogni fase d'uscita (L1, L2, L3) alimenta una zona con le sue utenze; i carichi trifase prendono tutte e tre le fasi. Solare, batteria e rete sono nella sezione «Fonti e casa».": "Un solo inversor trifásico: cada fase de salida (L1, L2, L3) alimenta una zona con sus cargas; las cargas trifásicas toman las tres fases. Solar, batería y red están en la sección «Fuentes y casa».", "Uscita inverter (opzionale)": "Salida del inversor (opcional)", "Potenza totale in uscita (W o kW)": "Potencia total de salida (W o kW)", "Potenza in uscita L{0} (W o kW)": "Potencia de salida L{0} (W o kW)", "Senza sensori l'uscita di ogni fase è la sua zona più la quota dei carichi trifase.": "Sin sensores la salida de cada fase es su zona más la cuota de las cargas trifásicas.", "Zona {0} · fase L{0}": "Zona {0} · fase L{0}", "Consumo della zona (W o kW, opzionale: se vuoto sommo le utenze)": "Consumo de la zona (W o kW, opcional: si está vacío sumo las cargas)", "Carichi sull'uscita trifase dell'inverter (prendono L1, L2 e L3).": "Cargas en la salida trifásica del inversor (toman L1, L2 y L3).", "Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Regla: si configuras el total y las fases, la tarjeta usa las fases (cálculo más preciso). Potencia: sin sensores sumo las cargas de abajo. Energía de una fase: si falta su contador la obtengo del contador de energía total; si falta también ese la estimo a partir de la potencia.", "Inverter trifase (3 zone, una per fase, + uscita trifase)": "Inversor trifásico (3 zonas, una por fase, + salida trifásica)", "Percentuale delle utenze sul totale dell'impianto (invece che sulla zona)": "Porcentaje de las cargas sobre el total de la instalación (en lugar de la zona)", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla zona)": "Porcentaje de las cargas no monitorizadas sobre el total de la instalación (en lugar de la zona)", "Percentuale delle utenze UPS riferita a": "Porcentaje de las cargas SAI respecto a", "Sola linea UPS dell'inverter": "Solo la línea SAI del inversor", "Tutte le uscite UPS": "Todas las salidas SAI", "Totale dell'impianto di casa": "Total de la instalación de la casa", "Uscita UPS": "Salida SAI", "Fasce di rendimento MPPT": "Franjas de rendimiento MPPT", "Inverter FV {0}": "Inversor FV {0}", "UPS": "SAI", "Su cosa calcolare le percentuali mostrate.": "Sobre qué calcular los porcentajes mostrados.", "Su cosa calcolare le percentuali mostrate. Il ramo LOAD (Casa) comprende la sua quota dei carichi trifase.": "Sobre qué calcular los porcentajes mostrados. La rama LOAD (Casa) incluye su parte de las cargas trifásicas.", "Su cosa calcolare le percentuali mostrate. Ogni zona comprende la sua quota dei carichi trifase.": "Sobre qué calcular los porcentajes mostrados. Cada zona incluye su parte de las cargas trifásicas.", "Percentuale delle utenze LOAD (Casa) riferita a": "Porcentaje de las cargas LOAD (Casa) respecto a", "Percentuale dei carichi trifase riferita a": "Porcentaje de las cargas trifásicas respecto a", "Percentuale dei non monitorati LOAD (Casa) riferita a": "Porcentaje de no monitorizados LOAD (Casa) respecto a", "Percentuale dei non monitorati UPS riferita a": "Porcentaje de no monitorizados SAI respecto a", "Percentuale delle utenze riferita a": "Porcentaje de las cargas respecto a", "Percentuale dei non monitorati riferita a": "Porcentaje de no monitorizados respecto a", "Solo il ramo LOAD dell'inverter": "Solo la rama LOAD del inversor", "Tutti i rami LOAD": "Todas las ramas LOAD", "Ramo LOAD + linea UPS dello stesso inverter": "Rama LOAD + línea SAI del mismo inversor", "Tutti i rami LOAD + tutte le linee UPS": "Todas las ramas LOAD + todas las líneas SAI", "Solo la linea UPS dell'inverter": "Solo la línea SAI del inversor", "Tutte le linee UPS": "Todas las líneas SAI", "Linea UPS + ramo LOAD dello stesso inverter": "Línea SAI + rama LOAD del mismo inversor", "Tutte le linee UPS + tutti i rami LOAD": "Todas las líneas SAI + todas las ramas LOAD", "Solo il ramo LOAD (Casa)": "Solo la rama LOAD (Casa)", "Ramo LOAD + uscita UPS": "Rama LOAD + salida SAI", "Solo l'uscita UPS": "Solo la salida SAI", "Uscita UPS + ramo LOAD": "Salida SAI + rama LOAD", "Solo la zona": "Solo la zona", "Tutte le zone": "Todas las zonas"},
  fr: {"STIMATA": "ESTIMÉE", "Calcolata in automatico: modificala per inserire l'importo reale.": "Calculée automatiquement : modifiez-la pour saisir le montant réel.", "STIMATA: calcolata in automatico con i tuoi prezzi. Per l'importo reale modificala nell'editor (Costi e bolletta).": "ESTIMÉE : calculée automatiquement avec vos prix. Pour le montant réel, modifiez-la dans l'éditeur (Coûts et facture).", "A fine periodo la bolletta viene aggiunta da sola come STIMATA; quando vuoi, modificala con l'importo reale.": "À la fin de la période, la facture est ajoutée automatiquement comme ESTIMÉE ; modifiez-la quand vous voulez avec le montant réel.", "Automatica (come Home Assistant)": "Automatique (comme Home Assistant)", "Fulmine": "Éclair", "Ventola": "Ventilateur", "Lavatrice": "Lave-linge", "Cucina": "Cuisine", "Computer": "Ordinateur", "Presa": "Prise", "Televisore": "Téléviseur", "Auto": "Voiture", "Luce": "Lumière", "Caldaia": "Chaudière", "Clima": "Clim", "Acqua": "Eau", "Pompa": "Pompe", "Stufa": "Poêle", "Inverter": "Onduleur", "Casa": "Maison", "Contatore": "Compteur", "Configurazione mancante": "Configuration manquante", "Elemento": "Élément", "Chiudi": "Fermer", "Solare": "Solaire", "Batteria": "Batterie", "Batteria {0}": "Batterie {0}", "Storico {0}": "Historique {0}", "Sottocarico": "Sous-charge", "Sottocarichi": "Sous-charges", "Sottocarichi {0}": "Sous-charges {0}", "UTENZA": "CHARGE", "Inverter {0}": "Onduleur {0}", "TOCCA PER LO STORICO": "TOUCHEZ POUR L'HISTORIQUE", "{0} · SOTTOCARICHI": "{0} · SOUS-CHARGES", "{0} SOTTOCARICO": "{0} SOUS-CHARGE", "{0} SOTTOCARICHI": "{0} SOUS-CHARGES", "Carichi non monitorati {0}": "Charges non surveillées {0}", "Carichi non monitorati": "Charges non surveillées", "Impostazioni {0}": "Réglages {0}", "IN {0}": "IN {0}", "IMPOSTAZIONI": "RÉGLAGES", "Impostazioni inverter": "Réglages de l'onduleur", "OUT {0}": "OUT {0}", "IMPOSTA": "RÉGLER", "BATTERIA PIENA": "BATTERIE PLEINE", "PIENA TRA {0}": "PLEINE DANS {0}", "SOTTO IL {0} %": "SOUS {0} %", "{0} % TRA {1}": "{0} % DANS {1}", "{0} carica": "{0} charge", "{0} potenza": "{0} puissance", "Rete": "Réseau", "INVERTER": "ONDULEUR", "IN": "IN", "CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE": "CHAÎNE D'ÉNERGIE · SOURCES › ONDULEUR › MAISON › CHARGES", "Apri l'editor della card e collega le entità: fonti, utenze, indicatori, inverter e storico.": "Ouvrez l'éditeur de la carte et reliez vos entités : sources, charges, indicateurs, onduleurs et historique.", "SOLARE": "SOLAIRE", "RETE": "RÉSEAU", "BATTERIA": "BATTERIE", "TRIFASE": "TRIPHASÉ", "Rete Enel": "Réseau électrique", "INVERTER {0}": "ONDULEUR {0}", "Fase L{0}": "Phase L{0}", "Casa {0}": "Maison {0}", "RETE TRIFASE": "RÉSEAU TRIPHASÉ", "{0} INVERTER": "{0} ONDULEURS", "{0} INVERTER · {0} CASE CON LE LORO UTENZE": "{0} ONDULEURS · {0} MAISONS AVEC LEURS CHARGES", "Dettaglio batterie": "Détail des batteries", "BATTERIE": "BATTERIES", "IN CARICA": "EN CHARGE", "IN SCARICA": "EN DÉCHARGE", "FERMA": "À L'ARRÊT", "BATTERIE · TOTALE": "BATTERIES · TOTAL", "{0} batteria, una per inverter": "{0} batterie, une par onduleur", "{0} batterie, una per inverter": "{0} batteries, une par onduleur", "IN EQUILIBRIO": "ÉQUILIBRÉES", "POTENZA NETTA": "PUISSANCE NETTE", "CARICA MEDIA": "CHARGE MOYENNE", "ENTRA · {0} batt.": "EN CHARGE · {0} batt.", "ESCE · {0} batt.": "EN DÉCHARGE · {0} batt.", "INDICATORI": "INDICATEURS", "Carico lo storico…": "Chargement de l'historique…", "Nessun dato nel periodo": "Aucune donnée sur la période", "MIN": "MIN", "MEDIA": "MOY", "MAX": "MAX", "non disp.": "n.d.", "POTENZA": "PUISSANCE", "TENSIONE": "TENSION", "CORRENTE": "COURANT", "PRELIEVO DALLA RETE": "SOUTIRAGE DU RÉSEAU", "IMMISSIONE IN RETE": "INJECTION DANS LE RÉSEAU", "INGRESSO SOLARE": "ENTRÉE SOLAIRE", "SOC AUTO": "SOC VOITURE", "SOGLIE": "SEUILS", "Chiudi storico": "Fermer l'historique", "STORICO": "HISTORIQUE", "Aggiungi le serie del grafico dall'editor.": "Ajoutez les séries du graphique depuis l'éditeur.", "PASSWORD PER MODIFICARE LE IMPOSTAZIONI": "MOT DE PASSE POUR MODIFIER LES RÉGLAGES", "PASSWORD PER COMANDARE GLI INTERRUTTORI": "MOT DE PASSE POUR COMMANDER LES INTERRUPTEURS", "Annulla": "Annuler", "Cancella": "Effacer", "PASSWORD ERRATA": "MOT DE PASSE INCORRECT", "SBLOCCATO · SI RIBLOCCA TRA {0} s": "DÉVERROUILLÉ · SE REVERROUILLE DANS {0} s", "BLOCCA": "VERROUILLER", "IMPOSTAZIONI E INTERRUTTORI PROTETTI DA PASSWORD": "RÉGLAGES ET INTERRUPTEURS PROTÉGÉS PAR MOT DE PASSE", "Diminuisci": "Diminuer", "Aumenta": "Augmenter", "Sblocca con password per modificare": "Déverrouillez avec le mot de passe pour modifier", "NON DISPONIBILE": "INDISPONIBLE", "ATTIVO": "ACTIF", "SPENTO": "ÉTEINT", "Inverter FV": "Onduleur PV", "Aggiungi impostazioni, interruttori e letture dall'editor.": "Ajoutez réglages, interrupteurs et mesures depuis l'éditeur.", "INVERTER · IMPOSTAZIONI": "ONDULEUR · RÉGLAGES", "ONLINE": "EN LIGNE", "OFFLINE": "HORS LIGNE", "dominio.nome_entita": "domaine.nom_entite", "↑ Su": "↑ Monter", "↓ Giù": "↓ Descendre", "Elimina": "Supprimer", "da configurare": "à configurer", "Potenza del sottocarico (W o kW)": "Puissance de la sous-charge (W ou kW)", "Nome": "Nom", "Sottocarichi ({0}/{1})": "Sous-charges ({0}/{1})", "Dettagliano questa utenza: sul quadrato appare un pulsante che apre l'elenco dei sottocarichi con il loro storico.": "Elles détaillent cette charge : un bouton apparaît sur la tuile et ouvre la liste des sous-charges avec leur historique.", "+ Aggiungi sottocarico": "+ Ajouter une sous-charge", "Potenza prodotta (W o kW) — con il secondo MPPT compilato è quella dell'MPPT 1": "Puissance produite (W ou kW) — si le deuxième MPPT est renseigné, c'est celle du MPPT 1", "Testo sotto il valore": "Texte sous la valeur", "Tensione di stringa (V, opzionale: appare nel grafico)": "Tension de string (V, facultatif : affichée dans le graphique)", "Corrente di stringa (A, opzionale: se vuota la calcolo da potenza / tensione)": "Courant de string (A, facultatif : si vide, calculé à partir de la puissance / tension)", "Potenza dell'MPPT {0} (W o kW)": "Puissance du MPPT {0} (W ou kW)", "Tensione di stringa (V, opzionale)": "Tension de string (V, facultatif)", "Corrente di stringa (A, opzionale)": "Courant de string (A, facultatif)", "Con più MPPT la card mostra i cerchi affiancati che si uniscono in una sola linea verso l'inverter; il totale solare è la somma (fino a 4 MPPT).": "Avec plusieurs MPPT, la carte affiche les cercles côte à côte qui se rejoignent en une seule ligne vers l'onduleur ; le total solaire est la somme (jusqu'à 4 MPPT).", "Potenza prelevata dalla rete (W o kW)": "Puissance soutirée au réseau (W ou kW)", "Tensione di rete (opzionale)": "Tension du réseau (facultatif)", "Frequenza di rete in Hz (opzionale, mostrata nel riquadro inverter)": "Fréquence du réseau en Hz (facultatif, affichée dans le cadre de l'onduleur)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario). L'immissione in rete è negativa e il grafico la mostra sotto lo zero.": "Puissance positive = soutirage du réseau (décochez si votre capteur fonctionne à l'envers). L'injection dans le réseau est négative et le graphique l'affiche sous zéro.", "Potenza della batteria (W o kW)": "Puissance de la batterie (W ou kW)", "Carica della batteria (%)": "Charge de la batterie (%)", "Batteria 1": "Batterie 1", "Capacità totale del pacco (kWh)": "Capacité totale du pack (kWh)", "es. 10,24": "ex. 10,24", "Carica residua desiderata (%)": "Charge résiduelle souhaitée (%)", "La capacità è quella di tutto il pacco (somma delle batterie). Con la capacità impostata compare il tempo stimato: in carica, quanto manca al 100 %; in scarica, quanto resta prima della carica residua desiderata.": "La capacité est celle de tout le pack (somme des batteries). Une fois la capacité renseignée, le temps estimé s'affiche : en charge, le temps restant avant 100 % ; en décharge, le temps restant avant la charge résiduelle souhaitée.", "Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)": "Puissance positive = en charge (décochez si votre capteur fonctionne à l'envers)", "Potenza della batteria 2 (W o kW)": "Puissance de la batterie 2 (W ou kW)", "Carica della batteria 2 (%)": "Charge de la batterie 2 (%)", "Batteria 2": "Batterie 2", "Se compilata, la card mostra due cerchi batteria affiancati. Se lasci vuoto ne mostra uno solo.": "Si elle est renseignée, la carte affiche deux cercles de batterie côte à côte. Sinon, un seul.", "Batteria 2 (opzionale)": "Batterie 2 (facultatif)", "Consumo della casa (opzionale: se vuoto lo calcolo dai flussi)": "Consommation de la maison (facultatif : si vide, calculée à partir des flux)", "Potenza dell'utenza (W o kW)": "Puissance de la charge (W ou kW)", "Icona": "Icône", "Testo sotto il nome (opzionale)": "Texte sous le nom (facultatif)", "es. CLIMA": "ex. CLIM", "…oppure entità da mostrare sotto il nome (es. umidità)": "…ou entité à afficher sous le nom (ex. humidité)", "Carica dell'auto in % (per auto / wallbox, opzionale: appare sopra e nel grafico)": "Charge de la voiture en % (pour voiture / wallbox, facultatif : affichée au-dessus et dans le graphique)", "Da questo valore in su": "À partir de cette valeur", "Colore": "Couleur", "Entità": "Entité", "Unità (vuoto = quella dell'entità)": "Unité (vide = celle de l'entité)", "Minimo della barra": "Minimum de la barre", "Massimo della barra": "Maximum de la barre", "Decimali": "Décimales", "auto": "auto", "Colori e soglie": "Couleurs et seuils", "Colore di base (sotto la prima soglia)": "Couleur de base (sous le premier seuil)", "Nessuna soglia: l'indicatore resta sempre del colore di base.": "Aucun seuil : l'indicateur garde toujours la couleur de base.", "+ Aggiungi soglia": "+ Ajouter un seuil", "Disattiva le soglie di questo indicatore (le righe restano salvate)": "Désactiver les seuils de cet indicateur (les lignes restent enregistrées)", "Ogni soglia vale «da questo valore in su». Le soglie si possono mettere in qualsiasi ordine e quante ne vuoi.": "Chaque seuil signifie « à partir de cette valeur ». Les seuils peuvent être dans n'importe quel ordre et en nombre illimité.", "Entità (select o number)": "Entité (select ou number)", "Aspetto (per le select)": "Apparence (pour les select)", "Automatico (3 opzioni o meno: pulsanti, altrimenti elenco)": "Automatique (3 options ou moins : boutons, sinon liste)", "Pulsanti": "Boutons", "Elenco a discesa": "Liste déroulante", "Entità (W o kW)": "Entité (W ou kW)", "MPPT {0} (opzionale)": "MPPT {0} (facultatif)", "MPPT {0}": "MPPT {0}", "Potenza (W o kW)": "Puissance (W ou kW)", "Carica dell'auto in % (per auto / wallbox, opzionale)": "Charge de la voiture en % (pour voiture / wallbox, facultatif)", "Fase di rete": "Phase du réseau", "Potenza della fase (W o kW)": "Puissance de la phase (W ou kW)", "Tensione della fase (opzionale)": "Tension de la phase (facultatif)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario: l'immissione in rete diventa negativa nel grafico)": "Puissance positive = soutirage du réseau (décochez si votre capteur fonctionne à l'envers : l'injection dans le réseau devient négative dans le graphique)", "Solare (MPPT)": "Solaire (MPPT)", "Capacità (kWh)": "Capacité (kWh)", "es. 5,12": "ex. 5,12", "Utenze ({0}/{1})": "Charges ({0}/{1})", "+ Aggiungi utenza": "+ Ajouter une charge", "Impostazioni inverter (popup dell'inverter)": "Réglages de l'onduleur (fenêtre de l'onduleur)", "Titolo": "Titre", "Se compili almeno un campo, il riquadro dell'inverter diventa cliccabile e apre queste impostazioni. La password è quella della sezione «Inverter».": "Si vous renseignez au moins un champ, le cadre de l'onduleur devient cliquable et ouvre ces réglages. Le mot de passe est celui de la section « Onduleur ».", "Impostazioni (select / number)": "Réglages (select / number)", "+ Aggiungi impostazione": "+ Ajouter un réglage", "Interruttori": "Interrupteurs", "+ Aggiungi interruttore": "+ Ajouter un interrupteur", "Letture": "Mesures", "+ Aggiungi lettura": "+ Ajouter une mesure", "Lingua": "Langue", "Fotovoltaico": "Photovoltaïque", "Sopra il titolo": "Au-dessus du titre", "ENERGIA": "ÉNERGIE", "Modalità": "Mode", "Singolo inverter": "Onduleur unique", "Multi inverter (fino a 3, uno per fase)": "Multi-onduleurs (jusqu'à 3, un par phase)", "Multi inverter: ogni inverter ha la sua fase di rete, i suoi MPPT, la sua batteria e le sue utenze. La sezione «Rete» resta quella della rete totale (se vuota la calcolo sommando le fasi).": "Multi-onduleurs : chaque onduleur a sa phase du réseau, ses MPPT, sa batterie et ses charges. La section « Réseau » reste celle du réseau total (si vide, calculée en additionnant les phases).", "Batteria unica collegata a più inverter: la capacità totale e la carica residua desiderata si impostano solo nel primo inverter (per i tempi di carica/scarica uso quella capacità; le potenze le sommo da tutti gli inverter)": "Batterie unique reliée à plusieurs onduleurs : la capacité totale et la charge résiduelle souhaitée se renseignent uniquement sur le premier onduleur (les temps de charge/décharge utilisent cette capacité ; les puissances sont additionnées sur tous les onduleurs)", "Generale": "Général", "Fonti e casa": "Sources et maison", "Nessuna utenza. Ne puoi aggiungere fino a {0}: ognuna ha la sua linea animata e la sua quota sul consumo.": "Aucune charge. Vous pouvez en ajouter jusqu'à {0} : chacune a sa ligne animée et sa part de la consommation.", "Inverter ({0}/{1})": "Onduleurs ({0}/{1})", "Nessun inverter. Aggiungine fino a {0} (uno per fase).": "Aucun onduleur. Ajoutez-en jusqu'à {0} (un par phase).", "+ Aggiungi inverter": "+ Ajouter un onduleur", "Indicatori ({0}/{1})": "Indicateurs ({0}/{1})", "Aspetto": "Apparence", "Anello": "Anneau", "Tessere con barra": "Tuiles avec barre", "Barra a soglie visibili": "Barre à seuils visibles", "Anello a soglie visibili": "Anneau à seuils visibles", "Nessun indicatore. Ne puoi aggiungere fino a {0} (3 file da 6 su schermo largo). Toccandoli la card mostra lo storico a 24 ore e 7 giorni.": "Aucun indicateur. Vous pouvez en ajouter jusqu'à {0} (3 rangées de 6 sur grand écran). En les touchant, la carte affiche l'historique sur 24 heures et 7 jours.", "+ Aggiungi indicatore": "+ Ajouter un indicateur", "Titolo delle letture": "Titre des mesures", "Letture (Inverter FV)": "Mesures (onduleur PV)", "Password": "Mot de passe", "Proteggi con password": "Protéger par mot de passe", "Password (solo cifre)": "Mot de passe (chiffres uniquement)", "Si riblocca dopo (secondi)": "Reverrouillage après (secondes)", "Proteggi le impostazioni": "Protéger les réglages", "Proteggi gli interruttori": "Protéger les interrupteurs", "Una sola password sblocca tutto per il tempo indicato. Serve a evitare i tocchi involontari: la password resta scritta nella configurazione della plancia, quindi non è una protezione di sicurezza.": "Un seul mot de passe déverrouille tout pendant la durée indiquée. Il sert à éviter les appuis involontaires : le mot de passe est écrit dans la configuration du tableau de bord, ce n'est donc pas une protection de sécurité.", "Inverter: impostazioni, interruttori, letture": "Onduleur : réglages, interrupteurs, mesures", "STORICO POTENZE": "HISTORIQUE DES PUISSANCES", "Altezza del grafico (px)": "Hauteur du graphique (px)", "Stile": "Style", "Linee": "Lignes", "Linee con area": "Lignes avec aire", "Intervalli selezionabili": "Périodes sélectionnables", "Serie ({0}/{1})": "Séries ({0}/{1})", "+ Aggiungi serie": "+ Ajouter une série", "Storico potenze": "Historique des puissances", "Versione installata": "Version installée", "Se dopo un aggiornamento qui vedi ancora il numero vecchio, la pagina sta usando il file in cache: controlla che la risorsa punti al file nuovo e ricarica.": "Si après une mise à jour vous voyez encore l'ancien numéro ici, la page utilise le fichier en cache : vérifiez que la ressource pointe vers le nouveau fichier et rechargez.", "Informazioni": "Informations", "24 H": "24 H", "7 G": "7 J", "30 G": "30 J", "24 ore": "24 heures", "7 giorni": "7 jours", "30 giorni": "30 jours", "Secondo MPPT (opzionale)": "Deuxième MPPT (facultatif)", "Terzo MPPT (opzionale)": "Troisième MPPT (facultatif)", "Quarto MPPT (opzionale)": "Quatrième MPPT (facultatif)", "QUOTA SUL CONSUMO": "PART DE LA CONSOMMATION", "IMPOSTAZIONI INVERTER": "RÉGLAGES DE L'ONDULEUR", "ULTIME 24 ORE": "DERNIÈRES 24 HEURES", "ULTIMI 7 GIORNI": "7 DERNIERS JOURS", "ULTIMI 30 GIORNI": "30 DERNIERS JOURS", "ENERGIA CONSUMATA": "ÉNERGIE CONSOMMÉE", "ENERGIA PRODOTTA": "ÉNERGIE PRODUITE", "ENERGIA PRELEVATA": "ÉNERGIE SOUTIRÉE AU RÉSEAU", "ENERGIA BATTERIA · ENTRATA E USCITA": "ÉNERGIE DE LA BATTERIE · ENTRÉE ET SORTIE", "ENERGIA DELLA RETE · PRELIEVO E IMMISSIONE": "ÉNERGIE DU RÉSEAU · SOUTIRAGE ET INJECTION", "rispetto a ieri": "par rapport à hier", "rispetto alla settimana prima": "par rapport à la semaine précédente", "rispetto al mese prima": "par rapport au mois précédent", "rispetto all'anno prima": "par rapport à l'année précédente", "PRELEVATA": "SOUTIRÉE", "IMMESSA": "INJECTÉE", "Caricamento…": "Chargement…", "Impossibile leggere le statistiche di energia": "Impossible de lire les statistiques d'énergie", "Nessun dato di energia in questo periodo": "Aucune donnée d'énergie pour cette période", "Tocca una barra per il dettaglio": "Touchez une barre pour le détail", "SALDO": "SOLDE", "MEDIA / ORA": "MOY. / HEURE", "MEDIA / MESE": "MOY. / MOIS", "MEDIA / GIORNO": "MOY. / JOUR", "PICCO": "PIC", "MINIMO": "MINIMUM", "GIORNO": "JOUR", "SETTIMANA": "SEMAINE", "MESE": "MOIS", "ANNO": "ANNÉE", "OGGI": "AUJOURD'HUI", "Periodo precedente": "Période précédente", "Periodo successivo": "Période suivante", "Scegli la data": "Choisir la date", "Energia consumata: contatore in kWh (opzionale)": "Énergie consommée : compteur en kWh (facultatif)", "Energia prodotta: contatore in kWh (opzionale)": "Énergie produite : compteur en kWh (facultatif)", "Energia prelevata dalla rete: contatore in kWh (opzionale)": "Énergie soutirée au réseau : compteur en kWh (facultatif)", "Energia immessa in rete: contatore in kWh (opzionale)": "Énergie injectée dans le réseau : compteur en kWh (facultatif)", "Energia in carica: contatore in kWh (opzionale)": "Énergie en charge : compteur en kWh (facultatif)", "Energia in scarica: contatore in kWh (opzionale)": "Énergie en décharge : compteur en kWh (facultatif)", "I contatori di energia (kWh) devono essere sensori con totale che cresce (state_class total_increasing o total), registrati da Home Assistant. Con un contatore configurato, il popup mostra l'energia per giorno, settimana, mese e anno.": "Les compteurs d'énergie (kWh) doivent être des capteurs dont le total ne fait qu'augmenter (state_class total_increasing ou total), enregistrés par Home Assistant. Avec un compteur configuré, la fenêtre affiche l'énergie par jour, semaine, mois et année.", "MPPT · ENERGIA TOTALE": "MPPT · ÉNERGIE TOTALE", "SOMMA DEGLI {0} MPPT": "SOMME DES {0} MPPT", "BATTERIE · ENERGIA TOTALE": "BATTERIES · ÉNERGIE TOTALE", "SOMMA DELLE 2 BATTERIE": "SOMME DES 2 BATTERIES", "Energia totale MPPT": "Énergie totale MPPT", "Energia totale batterie": "Énergie totale batteries", "Energia prodotta totale di tutti gli MPPT: contatore in kWh (opzionale, con 2 o più MPPT)": "Énergie totale produite par tous les MPPT : compteur en kWh (facultatif, avec 2 MPPT ou plus)", "Energia in carica totale delle due batterie: contatore in kWh (opzionale)": "Énergie totale chargée dans les deux batteries : compteur en kWh (facultatif)", "Energia in scarica totale delle due batterie: contatore in kWh (opzionale)": "Énergie totale déchargée des deux batteries : compteur en kWh (facultatif)", "Se hai un solo contatore che somma tutti gli MPPT, mettilo qui: sul punto dove le linee si uniscono compare un pallino che apre l'energia per giorno, settimana, mese e anno. Con un solo MPPT usa il campo qui sopra.": "Si vous avez un seul compteur qui additionne tous les MPPT, mettez-le ici : un petit point apparaît à la jonction des lignes et ouvre l'énergie par jour, semaine, mois et année. Avec un seul MPPT, utilisez le champ ci-dessus.", "Se hai un solo contatore che somma le due batterie, mettilo nei due campi «totale»: sul punto dove le linee delle batterie si uniscono compare un pallino che apre l'energia entrata e uscita. Con una sola batteria usa i campi della Batteria 1.": "Si vous avez un seul compteur qui additionne les deux batteries, mettez-le dans les deux champs « total » : un petit point apparaît à la jonction des lignes des batteries et ouvre l'énergie entrante et sortante. Avec une seule batterie, utilisez les champs de la Batterie 1.", "AUTO {0}": "VOITURE {0}", "Nome del SOC 1 (es. Renault 5)": "Nom du SOC 1 (ex. Renault 5)", "Carica della seconda auto in % (opzionale)": "Charge de la deuxième voiture en % (facultatif)", "Nome del SOC 2": "Nom du SOC 2", "Carica della terza auto in % (opzionale)": "Charge de la troisième voiture en % (facultatif)", "Nome del SOC 3": "Nom du SOC 3", "Con più di un SOC il popup mostra una scheda per ciascuno (con il nome che scegli) e sulla tile i valori si alternano ogni 5 secondi con la dicitura AUTO 1, AUTO 2, AUTO 3.": "Avec plusieurs SOC, la fenêtre affiche un onglet pour chacun (avec le nom de votre choix) et sur la tuile les valeurs alternent toutes les 5 secondes avec la mention VOITURE 1, VOITURE 2, VOITURE 3.", "SPEGNI": "ÉTEINDRE", "ACCENDI": "ALLUMER", "AVVIA": "LANCER", "ACCESO": "ALLUMÉ", "INVIO COMANDO…": "ENVOI DE LA COMMANDE…", "Pulsante di comando nel popup": "Bouton de commande dans le popup", "Entità da comandare (opzionale)": "Entité à commander (facultatif)", "Nome del pulsante": "Nom du bouton", "Nome del pulsante quando è attivo": "Nom du bouton quand il est actif", "Nel popup di questa utenza compare un pulsante per accendere o spegnere l'entità scelta (switch, luce, ecc.). Con button, input_button, script e scene il pulsante la avvia soltanto.": "Le popup de cette charge affiche un bouton pour allumer ou éteindre l'entité choisie (switch, lumière, etc.). Avec button, input_button, script et scene, le bouton ne fait que la lancer.", "Entità non disponibile o non valida": "Entité indisponible ou invalide", "AGGIORNATO {0}": "MIS À JOUR {0}", "{0} s fa": "il y a {0} s", "{0} min fa": "il y a {0} min", "{0} h {1} min fa": "il y a {0} h {1} min", "Allerta entità": "Alerte d'entité", "MPPT": "MPPT", "Casa e utenze": "Maison et charges", "Mostra un triangolo giallo sul cerchio o riquadro dell'entità quando Home Assistant la segnala non disponibile (unavailable), sconosciuta (unknown), vuota o inesistente. Scegli le sezioni da controllare.": "Affiche un triangle jaune sur le cercle ou la tuile de l'entité lorsque Home Assistant la signale indisponible, inconnue, vide ou inexistante. Choisissez les sections à surveiller.", "+ Aggiungi bolletta": "+ Ajouter une facture", "+ Aggiungi fascia oraria": "+ Ajouter une plage horaire", "A fasce": "Par tranches", "A fine periodo, a questo ritmo:": "À la fin de la période, à ce rythme :", "Accisa": "Accise", "Accisa (€/kWh)": "Accise (€/kWh)", "Al (escluso)": "Au (exclu)", "Alle ore": "Jusqu'à l'heure", "Altre voci": "Autres postes", "Apri bollette": "Ouvrir les factures", "BOLLETTA": "FACTURE", "BOLLETTE": "FACTURES", "Bimestrale": "Bimestrielle", "Biorario": "Biohoraire", "COSTO MEDIO": "COÛT MOYEN", "Calcolo bolletta": "Calcul de la facture", "Canone TV": "Redevance TV", "Canone TV (€/mese)": "Redevance TV (€/mois)", "Canone TV (€/anno, 10 rate gen–ott)": "Redevance TV (€/an, 10 échéances janv.–oct.)", "Costi e bolletta": "Coûts et facture", "Dal": "Du", "Dalle ore": "À partir de l'heure", "Data di partenza del calcolo (inizio di un periodo di fatturazione)": "Date de départ du calcul (début d'une période de facturation)", "Domenica e festivi": "Dimanche et jours fériés", "ENERGIA IMMESSA IN RETE": "ÉNERGIE INJECTÉE DANS LE RÉSEAU", "Energia": "Énergie", "Energia (kWh)": "Énergie (kWh)", "F23": "F23", "Fascia": "Tranche", "Fatturazione": "Facturation", "GIORNO {0}/{1}": "JOUR {0}/{1}", "Giorni": "Jours", "Giorno": "Jour", "IMMESSI OGGI": "INJECTÉS AUJOURD'HUI", "IVA (%)": "TVA (%)", "IVA {0} %": "TVA {0} %", "Imposta il prezzo nell'editor": "Indiquez le prix dans l'éditeur", "Lun–Sab": "Lun–Sam", "Lun–Ven": "Lun–Ven", "Massimo {0} bollette (un anno).": "Au maximum {0} factures (un an).", "Mensile": "Mensuelle", "Mostra il calcolo della bolletta": "Afficher le calcul de la facture", "Mostra ricavo energia immessa": "Afficher le revenu de l'énergie injectée", "Nessuna bolletta nello storico. Aggiungile dall'editor della card (Costi e bolletta).": "Aucune facture dans l'historique. Ajoutez-les depuis l'éditeur de la carte (Coûts et facture).", "Notte e festivi": "Nuit et jours fériés", "Orari": "Horaires", "Orari delle fasce": "Horaires des tranches", "Orari interi (0–24). Quello che non rientra nelle fasce indicate va all'ultima fascia: {0}. I festivi nazionali contano come domenica.": "Heures entières (0–24). Ce qui n'entre pas dans les tranches indiquées va à la dernière tranche : {0}. Les jours fériés nationaux comptent comme dimanche.", "PRELIEVO PER FASE": "PRÉLÈVEMENT PAR PHASE", "PROSSIMA BOLLETTA · STIMA IN TEMPO REALE": "PROCHAINE FACTURE · ESTIMATION EN TEMPS RÉEL", "Per la stima della bolletta scegli il contatore dell'energia prelevata della Rete (Fonti e casa).": "Pour estimer la facture, choisissez le compteur d'énergie prélevée du Réseau (Sources et maison).", "Personalizzati": "Personnalisés", "Potenza impegnata (kW)": "Puissance souscrite (kW)", "Prezzi": "Prix", "Prezzo energia (€/kWh)": "Prix de l'énergie (€/kWh)", "Prezzo energia immessa in rete (€/kWh)": "Prix de l'énergie injectée dans le réseau (€/kWh)", "Prezzo fisso": "Prix fixe", "Prezzo {0} (€/kWh)": "Prix {0} (€/kWh)", "Quota fissa": "Part fixe", "Quota fissa (€/mese)": "Part fixe (€/mois)", "Quota potenza": "Part puissance", "Quota potenza (€/kW al mese)": "Part puissance (€/kW par mois)", "RICAVO": "REVENU", "Rete e oneri": "Réseau et charges", "Rete e oneri (€/kWh)": "Réseau et charges (€/kWh)", "Ricavo energia immessa": "Revenu de l'énergie injectée", "STORICO · ULTIMI 12 MESI · {0} BOLLETTE": "HISTORIQUE · 12 DERNIERS MOIS · {0} FACTURES", "Sabato": "Samedi", "Serve il contatore dell'energia immessa nella Rete (Fonti e casa). Sotto il cerchio Rete compaiono i kWh immessi oggi e nel popup della Rete il ricavo.": "Il faut le compteur d'énergie injectée du Réseau (Sources et maison). Sous le cercle Réseau s'affichent les kWh injectés aujourd'hui et, dans le popup du Réseau, le revenu.", "Serve il contatore dell'energia prelevata della Rete (Fonti e casa). Il ricavo dell'energia immessa non fa parte della bolletta.": "Il faut le compteur d'énergie prélevée du Réseau (Sources et maison). Le revenu de l'énergie injectée ne fait pas partie de la facture.", "Standard (ARERA)": "Standard (ARERA)", "Standard: F1 lun–ven 8–19; F2 lun–ven 7–8 e 19–23, sabato 7–23; F3 il resto (notte, domenica e festivi).": "Standard : F1 lun–ven 8–19 ; F2 lun–ven 7–8 et 19–23, samedi 7–23 ; F3 le reste (nuit, dimanche et jours fériés).", "Standard: F1 lun–ven 8–19; F23 il resto (sera, notte, sabato, domenica e festivi).": "Standard : F1 lun–ven 8–19 ; F23 le reste (soir, nuit, samedi, dimanche et jours fériés).", "Standard: giorno lun–sab 7–23; notte e festivi il resto.": "Standard : jour lun–sam 7–23 ; nuit et jours fériés le reste.", "Storico bollette": "Historique des factures", "TOTALE 12 MESI": "TOTAL 12 MOIS", "Tipo di contratto": "Type de contrat", "Totale bolletta": "Total de la facture", "Totale da pagare": "Total à payer", "Tutti i giorni": "Tous les jours", "Valuta": "Devise", "al giorno": "par jour", "finora": "jusqu'ici", "giorno {0} di {1}": "jour {0} sur {1}", "nel periodo": "sur la période", "per kWh, tutto compreso": "par kWh, tout compris", "prima bolletta dello storico": "première facture de l'historique", "rispetto alla precedente": "par rapport à la précédente", "{0} bollette": "{0} factures", "CARICHI": "CHARGES", "Percentuale dei carichi sul totale delle uscite degli inverter (invece che sull'inverter che li alimenta)": "Pourcentage des charges sur le total des sorties des onduleurs (au lieu de l'onduleur qui les alimente)", "RESET": "RÉINITIALISER", "Pizzica per zoomare · doppio tocco = reset": "Pincez pour zoomer · double toucher = réinitialiser", "Trascina per ingrandire · doppio click = reset": "Faites glisser pour zoomer · double clic = réinitialiser", "Trascina la barra per scorrere nel tempo.": "Faites glisser la barre pour parcourir le temps.", "Carichi trifase": "Charges triphasées", "CARICHI TRIFASE": "CHARGES TRIPHASÉES", "CARICHI 3F": "CHARGES TRI", "Carico trifase": "Charge triphasée", "CARICO TRIFASE": "CHARGE TRIPHASÉE", "Stimato: totale diviso 3": "Estimé : total divisé par 3", "Totale: L1 + L2 + L3": "Total : L1 + L2 + L3", "Totale: sensore totale": "Total : capteur total", "Totale: somma dei carichi": "Total : somme des charges", "{0} carico alimentato da L1 + L2 + L3": "{0} charge alimentée par L1 + L2 + L3", "{0} carichi alimentati da L1 + L2 + L3": "{0} charges alimentées par L1 + L2 + L3", "Nessun carico trifase inserito": "Aucune charge triphasée ajoutée", "TOTALE · {0} MPPT": "TOTAL · {0} MPPT", "SOMMA DEI 3 SENSORI L1 + L2 + L3": "SOMME DES 3 CAPTEURS L1 + L2 + L3", "SENSORE TOTALE": "CAPTEUR TOTAL", "SOMMA DEI CARICHI INSERITI": "SOMME DES CHARGES AJOUTÉES", "Grafico per fase non disponibile: imposta i 3 sensori di potenza L1 · L2 · L3 dei carichi trifase per vederlo.": "Graphique par phase indisponible : définissez les 3 capteurs de puissance L1 · L2 · L3 des charges triphasées pour le voir.", "SENSORI L1 · L2 · L3 DEL CARICO": "CAPTEURS L1 · L2 · L3 DE LA CHARGE", "SOLO SENSORE TOTALE · FASI STIMATE": "CAPTEUR TOTAL SEUL · PHASES ESTIMÉES", "Grafici per fase non disponibili: imposta i sensori di potenza L1 · L2 · L3 di questo carico per vederli.": "Graphiques par phase indisponibles : définissez les capteurs de puissance L1 · L2 · L3 de cette charge pour les voir.", "CARICHI · TOTALE": "CHARGES · TOTAL", "PER FASE: CASA + QUOTA CARICHI 3F": "PAR PHASE : MAISON + PART DES CHARGES TRI", "PER FASE: CASA 1 · CASA 2 · CASA 3": "PAR PHASE : MAISON 1 · MAISON 2 · MAISON 3", "Per i grafici per fase servono i sensori Casa di tutti e 3 gli inverter.": "Les graphiques par phase nécessitent les capteurs Maison des 3 onduleurs.", "QUOTA CARICHI 3F SU L{0}": "PART DES CHARGES TRI SUR L{0}", "FASE L{0}": "PHASE L{0}", "INDIETRO": "RETOUR", "Dettaglio fase L{0}": "Détail phase L{0}", "POTENZA TOTALE": "PUISSANCE TOTALE", "MASSIMO 24 ORE": "MAX 24 HEURES", "MASSIMO 7 GIORNI": "MAX 7 JOURS", "ENERGIA 24 ORE": "ÉNERGIE 24 HEURES", "ENERGIA 7 GIORNI": "ÉNERGIE 7 JOURS", "Nessun dato": "Aucune donnée", "CONTATORI L1 + L2 + L3": "COMPTEURS L1 + L2 + L3", "DA CONTATORE": "DU COMPTEUR", "STIMATA DALLA POTENZA": "ESTIMÉE À PARTIR DE LA PUISSANCE", "RICAVATA DAL CONTATORE TOTALE": "DÉDUITE DU COMPTEUR TOTAL", "IN PARTE STIMATA DALLA POTENZA": "EN PARTIE ESTIMÉE À PARTIR DE LA PUISSANCE", "CONTATORE CASA + 3F RICAVATA DAL TOTALE": "COMPTEUR MAISON + TRI DÉDUITE DU TOTAL", "CONTATORI CASE + CARICHI 3F": "COMPTEURS MAISONS + CHARGES TRI", "CONTATORI DELLE 3 CASE": "COMPTEURS DES 3 MAISONS", "CONTATORE CASA {0} + CONTATORE 3F L{0}": "COMPTEUR MAISON {0} + COMPTEUR TRI L{0}", "CONTATORE CASA {0}": "COMPTEUR MAISON {0}", "Uscita inverter": "Sortie onduleur", "Potenza in uscita dell'inverter (opzionale: se vuoto la calcolo dai flussi)": "Puissance de sortie de l'onduleur (optionnel : si vide je la calcule à partir des flux)", "Potenza L{0} (opzionale)": "Puissance L{0} (optionnel)", "Energia L{0}: contatore in kWh (opzionale)": "Énergie L{0} : compteur en kWh (optionnel)", "Carichi trifase ({0}/{1})": "Charges triphasées ({0}/{1})", "Carichi alimentati da tutte e 3 le fasi (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3): servono 3 inverter. Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Charges alimentées par les 3 phases (L1 = onduleur 1, L2 = onduleur 2, L3 = onduleur 3) : il faut 3 onduleurs. Règle : si vous définissez le total et les phases, la carte utilise les phases (calcul plus précis). Puissance : sans capteurs j'additionne les charges ci-dessous. Énergie d'une phase : si son compteur manque je la déduis du compteur d'énergie total ; s'il manque aussi je l'estime à partir de la puissance.", "Potenza ed energia totali (opzionali)": "Puissance et énergie totales (optionnelles)", "Potenza totale (un sensore)": "Puissance totale (un capteur)", "Energia totale: contatore in kWh (opzionale)": "Énergie totale : compteur en kWh (optionnel)", "Carichi ({0}/{1})": "Charges ({0}/{1})", "Nessun carico trifase. Il cerchio compare anche senza carichi, se imposti il sensore totale o i 3 sensori di fase.": "Aucune charge triphasée. Le cercle apparaît aussi sans charges si vous définissez le capteur total ou les 3 capteurs de phase.", "+ Aggiungi carico trifase": "+ Ajouter une charge triphasée", "Potenza totale (W o kW)": "Puissance totale (W ou kW)", "Percentuale delle utenze sul totale dell'impianto (3 case + carichi trifase) invece che sulla casa a cui sono collegate": "Pourcentage des charges sur le total de l'installation (3 maisons + charges triphasées) au lieu de la maison à laquelle elles sont reliées", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla casa)": "Pourcentage des charges non surveillées sur le total de l'installation (au lieu de la maison)", "Basso": "Faible", "Medio": "Moyen", "Buono": "Bon", "Ottimo": "Excellent", "Molto basso": "Très faible", "RENDIMENTO {0} % DI {1}": "RENDEMENT {0} % DE {1}", "UPS {0}": "ASI {0}", "Zona {0}": "Zone {0}", "{0} carico · da L1 + L2 + L3": "{0} charge · de L1 + L2 + L3", "{0} carichi · da L1 + L2 + L3": "{0} charges · de L1 + L2 + L3", "solo sensori L1 · L2 · L3": "capteurs L1 · L2 · L3 seulement", "solo sensore totale": "capteur total seulement", "USCITA UPS": "SORTIE ASI", "Rete Enel trifase": "Réseau triphasé", "non mon. {0} · {1} %": "non mes. {0} · {1} %", "Uscita trifase": "Sortie triphasée", "INVERTER TRIFASE": "ONDULEUR TRIPHASÉ", "Uscita per fase": "Sortie par phase", "BARRA L1 · L2 · L3": "BARRE L1 · L2 · L3", "INVERTER TRIFASE · 3 ZONE (L1 · L2 · L3) + USCITA TRIFASE": "ONDULEUR TRIPHASÉ · 3 ZONES (L1 · L2 · L3) + SORTIE TRIPHASÉE", "Non monitorati · {0} %": "Non mesurées · {0} %", "LOAD · INV. {0}": "LOAD · OND. {0}", "UPS · INV. {0}": "ASI · OND. {0}", "USCITA UPS (BACKUP)": "SORTIE ASI (SECOURS)", "PER FASE: ZONA + QUOTA CARICHI 3F": "PAR PHASE : ZONE + PART CHARGES TRI", "PER FASE: ZONA 1 · ZONA 2 · ZONA 3": "PAR PHASE : ZONE 1 · ZONE 2 · ZONE 3", "PER FASE: CASA + UPS + QUOTA CARICHI 3F": "PAR PHASE : MAISON + ASI + PART CHARGES TRI", "PER FASE: CASA + UPS DI OGNI INVERTER": "PAR PHASE : MAISON + ASI DE CHAQUE ONDULEUR", "Per i grafici per fase servono i sensori di tutte e 3 le zone.": "Les graphiques par phase nécessitent les capteurs des 3 zones.", "Con l’uscita UPS serve anche il suo sensore.": "Avec la sortie ASI, son capteur est aussi nécessaire.", "INVERTER TRIFASE · USCITA": "ONDULEUR TRIPHASÉ · SORTIE", "SENSORI DI USCITA L1 · L2 · L3": "CAPTEURS DE SORTIE L1 · L2 · L3", "SENSORE DI USCITA TOTALE": "CAPTEUR DE SORTIE TOTAL", "Grafico per fase non disponibile: imposta i 3 sensori di uscita L1 · L2 · L3 dell'inverter per vederlo.": "Graphique par phase indisponible : définissez les 3 capteurs de sortie L1 · L2 · L3 de l'onduleur pour le voir.", "USCITA L{0}": "SORTIE L{0}", "USCITA": "SORTIE", "Potenza di picco delle stringhe di questo MPPT (Wp, opzionale: serve per il rendimento)": "Puissance crête des chaînes de ce MPPT (Wc, facultatif : sert au rendement)", "Potenza di picco (Wp, opzionale: serve per il rendimento)": "Puissance crête (Wc, facultatif : sert au rendement)", "es. 3200": "ex. 3200", "Fasi della rete (inverter trifase, opzionali)": "Phases du réseau (onduleur triphasé, facultatives)", "Potenza prelevata L{0} (W o kW)": "Puissance soutirée L{0} (W ou kW)", "Senza il sensore totale la potenza di rete è la somma delle 3 fasi.": "Sans le capteur total, la puissance réseau est la somme des 3 phases.", "Scegli l'inverter: ognuno ha le sue impostazioni, i suoi interruttori e le sue letture. La password è una sola per tutti.": "Choisissez l'onduleur : chacun a ses réglages, ses interrupteurs et ses relevés. Le mot de passe est le même pour tous.", "{0} voce": "{0} élément", "{0} voci": "{0} éléments", "Il riquadro {0} è cliccabile e apre queste impostazioni.": "Le cadre {0} est cliquable et ouvre ces réglages.", "Il riquadro {0} non è cliccabile: aggiungi almeno una voce con la sua entità.": "Le cadre {0} n'est pas cliquable : ajoutez au moins un élément avec son entité.", "Abilita l'uscita UPS (backup) dell'inverter": "Activer la sortie ASI (secours) de l'onduleur", "Potenza dell'uscita UPS (W o kW)": "Puissance de la sortie ASI (W ou kW)", "Energia dell'uscita UPS: contatore in kWh (opzionale)": "Énergie de la sortie ASI : compteur en kWh (facultatif)", "La differenza tra il sensore dell'uscita UPS e la somma delle sue utenze diventa «Carichi non monitorati». Senza sensore la potenza UPS è la somma delle utenze. Il riquadro inverter mostra LOAD + UPS; se la casa non ha il suo sensore la calcolo togliendo l'UPS.": "La différence entre le capteur de la sortie ASI et la somme de ses charges devient « Charges non mesurées ». Sans capteur, la puissance ASI est la somme des charges. Le cadre de l'onduleur affiche LOAD + ASI ; si la maison n'a pas son capteur, je la calcule en retirant l'ASI.", "Utenze UPS ({0}/{1})": "Charges ASI ({0}/{1})", "+ Aggiungi utenza UPS": "+ Ajouter une charge ASI", "Uscita UPS (backup)": "Sortie ASI (secours)", "Da {0} % fino a (%)": "De {0} % jusqu’à (%)", "+ Aggiungi fascia": "+ Ajouter une plage", "Personalizza colori, nomi e soglie": "Personnaliser couleurs, noms et seuils", "La metà superiore del bordo di ogni cerchio MPPT diventa un indicatore: rendimento = potenza attuale ÷ potenza di picco dell'MPPT (Wp, nel campo dell'MPPT). Le fasce restano visibili tenui e si accendono fino al rendimento attuale, ognuna col suo colore; la percentuale è scritta nel cerchio.": "La moitié supérieure du bord de chaque cercle MPPT devient un indicateur : rendement = puissance actuelle ÷ puissance crête du MPPT (Wc, dans le champ du MPPT). Les plages restent visibles en transparence et s’allument jusqu’au rendement actuel, chacune avec sa couleur ; le pourcentage est écrit dans le cercle.", "Mostra il bordo a fasce sui cerchi MPPT": "Afficher le bord à plages sur les cercles MPPT", "Numero di fasce": "Nombre de plages", "4 fasce (predefinite)": "4 plages (par défaut)", "3 fasce": "3 plages", "5 fasce": "5 plages", "Inverter trifase: uscita e zone": "Onduleur triphasé : sortie et zones", "Un solo inverter trifase: ogni fase d'uscita (L1, L2, L3) alimenta una zona con le sue utenze; i carichi trifase prendono tutte e tre le fasi. Solare, batteria e rete sono nella sezione «Fonti e casa».": "Un seul onduleur triphasé : chaque phase de sortie (L1, L2, L3) alimente une zone avec ses charges ; les charges triphasées prennent les trois phases. Solaire, batterie et réseau sont dans la section « Sources et maison ».", "Uscita inverter (opzionale)": "Sortie de l'onduleur (facultatif)", "Potenza totale in uscita (W o kW)": "Puissance totale de sortie (W ou kW)", "Potenza in uscita L{0} (W o kW)": "Puissance de sortie L{0} (W ou kW)", "Senza sensori l'uscita di ogni fase è la sua zona più la quota dei carichi trifase.": "Sans capteurs, la sortie de chaque phase est sa zone plus la part des charges triphasées.", "Zona {0} · fase L{0}": "Zone {0} · phase L{0}", "Consumo della zona (W o kW, opzionale: se vuoto sommo le utenze)": "Consommation de la zone (W ou kW, facultatif : si vide, j’additionne les charges)", "Carichi sull'uscita trifase dell'inverter (prendono L1, L2 e L3).": "Charges sur la sortie triphasée de l'onduleur (elles prennent L1, L2 et L3).", "Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Règle : si vous définissez le total et les phases, la carte utilise les phases (calcul plus précis). Puissance : sans capteurs j'additionne les charges ci-dessous. Énergie d'une phase : si son compteur manque je la déduis du compteur d'énergie total ; s'il manque aussi je l'estime à partir de la puissance.", "Inverter trifase (3 zone, una per fase, + uscita trifase)": "Onduleur triphasé (3 zones, une par phase, + sortie triphasée)", "Percentuale delle utenze sul totale dell'impianto (invece che sulla zona)": "Pourcentage des charges sur le total de l'installation (au lieu de la zone)", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla zona)": "Pourcentage des charges non mesurées sur le total de l'installation (au lieu de la zone)", "Percentuale delle utenze UPS riferita a": "Pourcentage des charges ASI rapporté à", "Sola linea UPS dell'inverter": "La seule ligne ASI de l'onduleur", "Tutte le uscite UPS": "Toutes les sorties ASI", "Totale dell'impianto di casa": "Total de l'installation de la maison", "Uscita UPS": "Sortie ASI", "Fasce di rendimento MPPT": "Plages de rendement MPPT", "Inverter FV {0}": "Onduleur PV {0}", "UPS": "ASI", "Su cosa calcolare le percentuali mostrate.": "Sur quoi calculer les pourcentages affichés.", "Su cosa calcolare le percentuali mostrate. Il ramo LOAD (Casa) comprende la sua quota dei carichi trifase.": "Sur quoi calculer les pourcentages affichés. La branche LOAD (Maison) comprend sa part des charges triphasées.", "Su cosa calcolare le percentuali mostrate. Ogni zona comprende la sua quota dei carichi trifase.": "Sur quoi calculer les pourcentages affichés. Chaque zone comprend sa part des charges triphasées.", "Percentuale delle utenze LOAD (Casa) riferita a": "Pourcentage des charges LOAD (Maison) rapporté à", "Percentuale dei carichi trifase riferita a": "Pourcentage des charges triphasées rapporté à", "Percentuale dei non monitorati LOAD (Casa) riferita a": "Pourcentage des non mesurés LOAD (Maison) rapporté à", "Percentuale dei non monitorati UPS riferita a": "Pourcentage des non mesurés ASI rapporté à", "Percentuale delle utenze riferita a": "Pourcentage des charges rapporté à", "Percentuale dei non monitorati riferita a": "Pourcentage des non mesurés rapporté à", "Solo il ramo LOAD dell'inverter": "La seule branche LOAD de l'onduleur", "Tutti i rami LOAD": "Toutes les branches LOAD", "Ramo LOAD + linea UPS dello stesso inverter": "Branche LOAD + ligne ASI du même onduleur", "Tutti i rami LOAD + tutte le linee UPS": "Toutes les branches LOAD + toutes les lignes ASI", "Solo la linea UPS dell'inverter": "La seule ligne ASI de l'onduleur", "Tutte le linee UPS": "Toutes les lignes ASI", "Linea UPS + ramo LOAD dello stesso inverter": "Ligne ASI + branche LOAD du même onduleur", "Tutte le linee UPS + tutti i rami LOAD": "Toutes les lignes ASI + toutes les branches LOAD", "Solo il ramo LOAD (Casa)": "La seule branche LOAD (Maison)", "Ramo LOAD + uscita UPS": "Branche LOAD + sortie ASI", "Solo l'uscita UPS": "La seule sortie ASI", "Uscita UPS + ramo LOAD": "Sortie ASI + branche LOAD", "Solo la zona": "La seule zone", "Tutte le zone": "Toutes les zones"},
  de: {"STIMATA": "GESCHÄTZT", "Calcolata in automatico: modificala per inserire l'importo reale.": "Automatisch berechnet: bearbeite sie, um den echten Betrag einzutragen.", "STIMATA: calcolata in automatico con i tuoi prezzi. Per l'importo reale modificala nell'editor (Costi e bolletta).": "GESCHÄTZT: automatisch mit deinen Preisen berechnet. Für den echten Betrag im Editor bearbeiten (Kosten und Rechnung).", "A fine periodo la bolletta viene aggiunta da sola come STIMATA; quando vuoi, modificala con l'importo reale.": "Am Periodenende wird die Rechnung automatisch als GESCHÄTZT hinzugefügt; bearbeite sie jederzeit mit dem echten Betrag.", "Automatica (come Home Assistant)": "Automatisch (wie Home Assistant)", "Fulmine": "Blitz", "Ventola": "Lüfter", "Lavatrice": "Waschmaschine", "Cucina": "Küche", "Computer": "Computer", "Presa": "Steckdose", "Televisore": "Fernseher", "Auto": "Auto", "Luce": "Licht", "Caldaia": "Heizkessel", "Clima": "Klima", "Acqua": "Wasser", "Pompa": "Pumpe", "Stufa": "Ofen", "Inverter": "Wechselrichter", "Casa": "Haus", "Contatore": "Zähler", "Configurazione mancante": "Konfiguration fehlt", "Elemento": "Element", "Chiudi": "Schließen", "Solare": "Solar", "Batteria": "Batterie", "Batteria {0}": "Batterie {0}", "Storico {0}": "Verlauf {0}", "Sottocarico": "Unterverbraucher", "Sottocarichi": "Unterverbraucher", "Sottocarichi {0}": "Unterverbraucher {0}", "UTENZA": "VERBRAUCHER", "Inverter {0}": "Wechselrichter {0}", "TOCCA PER LO STORICO": "TIPPEN FÜR DEN VERLAUF", "{0} · SOTTOCARICHI": "{0} · UNTERVERBRAUCHER", "{0} SOTTOCARICO": "{0} UNTERVERBRAUCHER", "{0} SOTTOCARICHI": "{0} UNTERVERBRAUCHER", "Carichi non monitorati {0}": "Nicht erfasste Lasten {0}", "Carichi non monitorati": "Nicht erfasste Lasten", "Impostazioni {0}": "Einstellungen {0}", "IN {0}": "IN {0}", "IMPOSTAZIONI": "EINSTELLUNGEN", "Impostazioni inverter": "Wechselrichter-Einstellungen", "OUT {0}": "OUT {0}", "IMPOSTA": "EINSTELLEN", "BATTERIA PIENA": "BATTERIE VOLL", "PIENA TRA {0}": "VOLL IN {0}", "SOTTO IL {0} %": "UNTER {0} %", "{0} % TRA {1}": "{0} % IN {1}", "{0} carica": "{0} Ladung", "{0} potenza": "{0} Leistung", "Rete": "Netz", "INVERTER": "WECHSELRICHTER", "IN": "IN", "CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE": "ENERGIEKETTE · QUELLEN › WECHSELRICHTER › HAUS › VERBRAUCHER", "Apri l'editor della card e collega le entità: fonti, utenze, indicatori, inverter e storico.": "Öffne den Karteneditor und verknüpfe deine Entitäten: Quellen, Verbraucher, Kennzahlen, Wechselrichter und Verlauf.", "SOLARE": "SOLAR", "RETE": "NETZ", "BATTERIA": "BATTERIE", "TRIFASE": "DREIPHASIG", "Rete Enel": "Stromnetz", "INVERTER {0}": "WECHSELRICHTER {0}", "Fase L{0}": "Phase L{0}", "Casa {0}": "Haus {0}", "RETE TRIFASE": "DREIPHASIGES NETZ", "{0} INVERTER": "{0} WECHSELRICHTER", "{0} INVERTER · {0} CASE CON LE LORO UTENZE": "{0} WECHSELRICHTER · {0} HÄUSER MIT IHREN VERBRAUCHERN", "Dettaglio batterie": "Batteriedetails", "BATTERIE": "BATTERIEN", "IN CARICA": "LÄDT", "IN SCARICA": "ENTLÄDT", "FERMA": "INAKTIV", "BATTERIE · TOTALE": "BATTERIEN · GESAMT", "{0} batteria, una per inverter": "{0} Batterie, eine pro Wechselrichter", "{0} batterie, una per inverter": "{0} Batterien, eine pro Wechselrichter", "IN EQUILIBRIO": "AUSGEGLICHEN", "POTENZA NETTA": "NETTOLEISTUNG", "CARICA MEDIA": "MITTLERE LADUNG", "ENTRA · {0} batt.": "LADEN · {0} Batt.", "ESCE · {0} batt.": "ENTLADEN · {0} Batt.", "INDICATORI": "KENNZAHLEN", "Carico lo storico…": "Verlauf wird geladen…", "Nessun dato nel periodo": "Keine Daten im Zeitraum", "MIN": "MIN", "MEDIA": "Ø", "MAX": "MAX", "non disp.": "n. v.", "POTENZA": "LEISTUNG", "TENSIONE": "SPANNUNG", "CORRENTE": "STROM", "PRELIEVO DALLA RETE": "NETZBEZUG", "IMMISSIONE IN RETE": "NETZEINSPEISUNG", "INGRESSO SOLARE": "SOLAREINGANG", "SOC AUTO": "SOC AUTO", "SOGLIE": "SCHWELLEN", "Chiudi storico": "Verlauf schließen", "STORICO": "VERLAUF", "Aggiungi le serie del grafico dall'editor.": "Füge die Diagrammreihen im Editor hinzu.", "PASSWORD PER MODIFICARE LE IMPOSTAZIONI": "PASSWORT ZUM ÄNDERN DER EINSTELLUNGEN", "PASSWORD PER COMANDARE GLI INTERRUTTORI": "PASSWORT ZUM BEDIENEN DER SCHALTER", "Annulla": "Abbrechen", "Cancella": "Löschen", "PASSWORD ERRATA": "FALSCHES PASSWORT", "SBLOCCATO · SI RIBLOCCA TRA {0} s": "ENTSPERRT · SPERRT WIEDER IN {0} s", "BLOCCA": "SPERREN", "IMPOSTAZIONI E INTERRUTTORI PROTETTI DA PASSWORD": "EINSTELLUNGEN UND SCHALTER SIND PASSWORTGESCHÜTZT", "Diminuisci": "Verringern", "Aumenta": "Erhöhen", "Sblocca con password per modificare": "Mit Passwort entsperren, um zu ändern", "NON DISPONIBILE": "NICHT VERFÜGBAR", "ATTIVO": "EIN", "SPENTO": "AUS", "Inverter FV": "PV-Wechselrichter", "Aggiungi impostazioni, interruttori e letture dall'editor.": "Füge Einstellungen, Schalter und Messwerte im Editor hinzu.", "INVERTER · IMPOSTAZIONI": "WECHSELRICHTER · EINSTELLUNGEN", "ONLINE": "ONLINE", "OFFLINE": "OFFLINE", "dominio.nome_entita": "domain.entitaetsname", "↑ Su": "↑ Hoch", "↓ Giù": "↓ Runter", "Elimina": "Löschen", "da configurare": "noch einzurichten", "Potenza del sottocarico (W o kW)": "Leistung des Unterverbrauchers (W oder kW)", "Nome": "Name", "Sottocarichi ({0}/{1})": "Unterverbraucher ({0}/{1})", "Dettagliano questa utenza: sul quadrato appare un pulsante che apre l'elenco dei sottocarichi con il loro storico.": "Sie schlüsseln diesen Verbraucher auf: Auf der Kachel erscheint eine Schaltfläche, die die Liste der Unterverbraucher mit ihrem Verlauf öffnet.", "+ Aggiungi sottocarico": "+ Unterverbraucher hinzufügen", "Potenza prodotta (W o kW) — con il secondo MPPT compilato è quella dell'MPPT 1": "Erzeugte Leistung (W oder kW) — ist der zweite MPPT ausgefüllt, ist es die des MPPT 1", "Testo sotto il valore": "Text unter dem Wert", "Tensione di stringa (V, opzionale: appare nel grafico)": "Strangspannung (V, optional: erscheint im Diagramm)", "Corrente di stringa (A, opzionale: se vuota la calcolo da potenza / tensione)": "Strangstrom (A, optional: wenn leer, wird er aus Leistung / Spannung berechnet)", "Potenza dell'MPPT {0} (W o kW)": "Leistung des MPPT {0} (W oder kW)", "Tensione di stringa (V, opzionale)": "Strangspannung (V, optional)", "Corrente di stringa (A, opzionale)": "Strangstrom (A, optional)", "Con più MPPT la card mostra i cerchi affiancati che si uniscono in una sola linea verso l'inverter; il totale solare è la somma (fino a 4 MPPT).": "Bei mehreren MPPT zeigt die Karte die Kreise nebeneinander, die sich zu einer einzigen Linie zum Wechselrichter vereinen; die Solargesamtleistung ist die Summe (bis zu 4 MPPT).", "Potenza prelevata dalla rete (W o kW)": "Aus dem Netz bezogene Leistung (W oder kW)", "Tensione di rete (opzionale)": "Netzspannung (optional)", "Frequenza di rete in Hz (opzionale, mostrata nel riquadro inverter)": "Netzfrequenz in Hz (optional, im Wechselrichterfeld angezeigt)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario). L'immissione in rete è negativa e il grafico la mostra sotto lo zero.": "Positive Leistung = Netzbezug (Haken entfernen, wenn dein Sensor umgekehrt arbeitet). Die Netzeinspeisung ist negativ und wird im Diagramm unter null angezeigt.", "Potenza della batteria (W o kW)": "Batterieleistung (W oder kW)", "Carica della batteria (%)": "Batterieladung (%)", "Batteria 1": "Batterie 1", "Capacità totale del pacco (kWh)": "Gesamtkapazität des Akkupacks (kWh)", "es. 10,24": "z. B. 10,24", "Carica residua desiderata (%)": "Gewünschte Restladung (%)", "La capacità è quella di tutto il pacco (somma delle batterie). Con la capacità impostata compare il tempo stimato: in carica, quanto manca al 100 %; in scarica, quanto resta prima della carica residua desiderata.": "Die Kapazität ist die des gesamten Akkupacks (Summe der Batterien). Ist die Kapazität gesetzt, erscheint die geschätzte Zeit: beim Laden die Zeit bis 100 %, beim Entladen die Zeit bis zur gewünschten Restladung.", "Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)": "Positive Leistung = lädt (Haken entfernen, wenn dein Sensor umgekehrt arbeitet)", "Potenza della batteria 2 (W o kW)": "Leistung der Batterie 2 (W oder kW)", "Carica della batteria 2 (%)": "Ladung der Batterie 2 (%)", "Batteria 2": "Batterie 2", "Se compilata, la card mostra due cerchi batteria affiancati. Se lasci vuoto ne mostra uno solo.": "Ist sie ausgefüllt, zeigt die Karte zwei Batteriekreise nebeneinander. Bleibt sie leer, wird nur einer angezeigt.", "Batteria 2 (opzionale)": "Batterie 2 (optional)", "Consumo della casa (opzionale: se vuoto lo calcolo dai flussi)": "Hausverbrauch (optional: wenn leer, wird er aus den Flüssen berechnet)", "Potenza dell'utenza (W o kW)": "Leistung des Verbrauchers (W oder kW)", "Icona": "Symbol", "Testo sotto il nome (opzionale)": "Text unter dem Namen (optional)", "es. CLIMA": "z. B. KLIMA", "…oppure entità da mostrare sotto il nome (es. umidità)": "…oder Entität, die unter dem Namen angezeigt wird (z. B. Luftfeuchtigkeit)", "Carica dell'auto in % (per auto / wallbox, opzionale: appare sopra e nel grafico)": "Ladestand des Autos in % (für Auto / Wallbox, optional: erscheint oben und im Diagramm)", "Da questo valore in su": "Ab diesem Wert", "Colore": "Farbe", "Entità": "Entität", "Unità (vuoto = quella dell'entità)": "Einheit (leer = die der Entität)", "Minimo della barra": "Minimum des Balkens", "Massimo della barra": "Maximum des Balkens", "Decimali": "Nachkommastellen", "auto": "auto", "Colori e soglie": "Farben und Schwellen", "Colore di base (sotto la prima soglia)": "Grundfarbe (unter der ersten Schwelle)", "Nessuna soglia: l'indicatore resta sempre del colore di base.": "Keine Schwelle: Die Kennzahl behält immer die Grundfarbe.", "+ Aggiungi soglia": "+ Schwelle hinzufügen", "Disattiva le soglie di questo indicatore (le righe restano salvate)": "Schwellen dieser Kennzahl deaktivieren (die Zeilen bleiben gespeichert)", "Ogni soglia vale «da questo valore in su». Le soglie si possono mettere in qualsiasi ordine e quante ne vuoi.": "Jede Schwelle gilt „ab diesem Wert“. Die Schwellen können in beliebiger Reihenfolge und beliebiger Anzahl angelegt werden.", "Entità (select o number)": "Entität (select oder number)", "Aspetto (per le select)": "Darstellung (für Selects)", "Automatico (3 opzioni o meno: pulsanti, altrimenti elenco)": "Automatisch (bis 3 Optionen: Schaltflächen, sonst Liste)", "Pulsanti": "Schaltflächen", "Elenco a discesa": "Dropdown-Liste", "Entità (W o kW)": "Entität (W oder kW)", "MPPT {0} (opzionale)": "MPPT {0} (optional)", "MPPT {0}": "MPPT {0}", "Potenza (W o kW)": "Leistung (W oder kW)", "Carica dell'auto in % (per auto / wallbox, opzionale)": "Ladestand des Autos in % (für Auto / Wallbox, optional)", "Fase di rete": "Netzphase", "Potenza della fase (W o kW)": "Leistung der Phase (W oder kW)", "Tensione della fase (opzionale)": "Spannung der Phase (optional)", "Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario: l'immissione in rete diventa negativa nel grafico)": "Positive Leistung = Netzbezug (Haken entfernen, wenn dein Sensor umgekehrt arbeitet: die Netzeinspeisung wird im Diagramm negativ)", "Solare (MPPT)": "Solar (MPPT)", "Capacità (kWh)": "Kapazität (kWh)", "es. 5,12": "z. B. 5,12", "Utenze ({0}/{1})": "Verbraucher ({0}/{1})", "+ Aggiungi utenza": "+ Verbraucher hinzufügen", "Impostazioni inverter (popup dell'inverter)": "Wechselrichter-Einstellungen (Popup des Wechselrichters)", "Titolo": "Titel", "Se compili almeno un campo, il riquadro dell'inverter diventa cliccabile e apre queste impostazioni. La password è quella della sezione «Inverter».": "Füllst du mindestens ein Feld aus, wird das Wechselrichterfeld anklickbar und öffnet diese Einstellungen. Das Passwort ist das aus dem Abschnitt „Wechselrichter“.", "Impostazioni (select / number)": "Einstellungen (select / number)", "+ Aggiungi impostazione": "+ Einstellung hinzufügen", "Interruttori": "Schalter", "+ Aggiungi interruttore": "+ Schalter hinzufügen", "Letture": "Messwerte", "+ Aggiungi lettura": "+ Messwert hinzufügen", "Lingua": "Sprache", "Fotovoltaico": "Photovoltaik", "Sopra il titolo": "Über dem Titel", "ENERGIA": "ENERGIE", "Modalità": "Modus", "Singolo inverter": "Einzelner Wechselrichter", "Multi inverter (fino a 3, uno per fase)": "Mehrere Wechselrichter (bis zu 3, einer pro Phase)", "Multi inverter: ogni inverter ha la sua fase di rete, i suoi MPPT, la sua batteria e le sue utenze. La sezione «Rete» resta quella della rete totale (se vuota la calcolo sommando le fasi).": "Mehrere Wechselrichter: Jeder Wechselrichter hat seine eigene Netzphase, seine MPPT, seine Batterie und seine Verbraucher. Der Abschnitt „Netz“ bleibt das Gesamtnetz (wenn leer, wird es als Summe der Phasen berechnet).", "Batteria unica collegata a più inverter: la capacità totale e la carica residua desiderata si impostano solo nel primo inverter (per i tempi di carica/scarica uso quella capacità; le potenze le sommo da tutti gli inverter)": "Eine Batterie an mehreren Wechselrichtern: Gesamtkapazität und gewünschte Restladung werden nur beim ersten Wechselrichter eingetragen (für die Lade-/Entladezeiten wird diese Kapazität verwendet; die Leistungen werden über alle Wechselrichter summiert)", "Generale": "Allgemein", "Fonti e casa": "Quellen und Haus", "Nessuna utenza. Ne puoi aggiungere fino a {0}: ognuna ha la sua linea animata e la sua quota sul consumo.": "Keine Verbraucher. Du kannst bis zu {0} hinzufügen: Jeder hat seine animierte Linie und seinen Anteil am Verbrauch.", "Inverter ({0}/{1})": "Wechselrichter ({0}/{1})", "Nessun inverter. Aggiungine fino a {0} (uno per fase).": "Kein Wechselrichter. Füge bis zu {0} hinzu (einen pro Phase).", "+ Aggiungi inverter": "+ Wechselrichter hinzufügen", "Indicatori ({0}/{1})": "Kennzahlen ({0}/{1})", "Aspetto": "Darstellung", "Anello": "Ring", "Tessere con barra": "Kacheln mit Balken", "Barra a soglie visibili": "Balken mit sichtbaren Schwellen", "Anello a soglie visibili": "Ring mit sichtbaren Schwellen", "Nessun indicatore. Ne puoi aggiungere fino a {0} (3 file da 6 su schermo largo). Toccandoli la card mostra lo storico a 24 ore e 7 giorni.": "Keine Kennzahlen. Du kannst bis zu {0} hinzufügen (3 Reihen à 6 auf breitem Bildschirm). Beim Antippen zeigt die Karte den Verlauf für 24 Stunden und 7 Tage.", "+ Aggiungi indicatore": "+ Kennzahl hinzufügen", "Titolo delle letture": "Titel der Messwerte", "Letture (Inverter FV)": "Messwerte (PV-Wechselrichter)", "Password": "Passwort", "Proteggi con password": "Mit Passwort schützen", "Password (solo cifre)": "Passwort (nur Ziffern)", "Si riblocca dopo (secondi)": "Sperrt wieder nach (Sekunden)", "Proteggi le impostazioni": "Einstellungen schützen", "Proteggi gli interruttori": "Schalter schützen", "Una sola password sblocca tutto per il tempo indicato. Serve a evitare i tocchi involontari: la password resta scritta nella configurazione della plancia, quindi non è una protezione di sicurezza.": "Ein einziges Passwort entsperrt alles für die angegebene Zeit. Es dient dazu, versehentliche Berührungen zu vermeiden: Das Passwort steht in der Konfiguration des Dashboards und ist daher kein Sicherheitsschutz.", "Inverter: impostazioni, interruttori, letture": "Wechselrichter: Einstellungen, Schalter, Messwerte", "STORICO POTENZE": "LEISTUNGSVERLAUF", "Altezza del grafico (px)": "Höhe des Diagramms (px)", "Stile": "Stil", "Linee": "Linien", "Linee con area": "Linien mit Fläche", "Intervalli selezionabili": "Wählbare Zeiträume", "Serie ({0}/{1})": "Reihen ({0}/{1})", "+ Aggiungi serie": "+ Reihe hinzufügen", "Storico potenze": "Leistungsverlauf", "Versione installata": "Installierte Version", "Se dopo un aggiornamento qui vedi ancora il numero vecchio, la pagina sta usando il file in cache: controlla che la risorsa punti al file nuovo e ricarica.": "Siehst du nach einem Update hier noch die alte Nummer, verwendet die Seite die zwischengespeicherte Datei: Prüfe, ob die Ressource auf die neue Datei zeigt, und lade neu.", "Informazioni": "Info", "24 H": "24 H", "7 G": "7 T", "30 G": "30 T", "24 ore": "24 Stunden", "7 giorni": "7 Tage", "30 giorni": "30 Tage", "Secondo MPPT (opzionale)": "Zweiter MPPT (optional)", "Terzo MPPT (opzionale)": "Dritter MPPT (optional)", "Quarto MPPT (opzionale)": "Vierter MPPT (optional)", "QUOTA SUL CONSUMO": "ANTEIL AM VERBRAUCH", "IMPOSTAZIONI INVERTER": "WECHSELRICHTER-EINSTELLUNGEN", "ULTIME 24 ORE": "LETZTE 24 STUNDEN", "ULTIMI 7 GIORNI": "LETZTE 7 TAGE", "ULTIMI 30 GIORNI": "LETZTE 30 TAGE", "ENERGIA CONSUMATA": "VERBRAUCHTE ENERGIE", "ENERGIA PRODOTTA": "ERZEUGTE ENERGIE", "ENERGIA PRELEVATA": "AUS DEM NETZ BEZOGENE ENERGIE", "ENERGIA BATTERIA · ENTRATA E USCITA": "BATTERIEENERGIE · EIN UND AUS", "ENERGIA DELLA RETE · PRELIEVO E IMMISSIONE": "NETZENERGIE · BEZUG UND EINSPEISUNG", "rispetto a ieri": "gegenüber gestern", "rispetto alla settimana prima": "gegenüber der Vorwoche", "rispetto al mese prima": "gegenüber dem Vormonat", "rispetto all'anno prima": "gegenüber dem Vorjahr", "PRELEVATA": "BEZOGEN", "IMMESSA": "EINGESPEIST", "Caricamento…": "Wird geladen…", "Impossibile leggere le statistiche di energia": "Energiestatistiken konnten nicht gelesen werden", "Nessun dato di energia in questo periodo": "Keine Energiedaten für diesen Zeitraum", "Tocca una barra per il dettaglio": "Balken antippen für Details", "SALDO": "SALDO", "MEDIA / ORA": "Ø / STUNDE", "MEDIA / MESE": "Ø / MONAT", "MEDIA / GIORNO": "Ø / TAG", "PICCO": "SPITZE", "MINIMO": "MINIMUM", "GIORNO": "TAG", "SETTIMANA": "WOCHE", "MESE": "MONAT", "ANNO": "JAHR", "OGGI": "HEUTE", "Periodo precedente": "Voriger Zeitraum", "Periodo successivo": "Nächster Zeitraum", "Scegli la data": "Datum wählen", "Energia consumata: contatore in kWh (opzionale)": "Verbrauchte Energie: Zähler in kWh (optional)", "Energia prodotta: contatore in kWh (opzionale)": "Erzeugte Energie: Zähler in kWh (optional)", "Energia prelevata dalla rete: contatore in kWh (opzionale)": "Aus dem Netz bezogene Energie: Zähler in kWh (optional)", "Energia immessa in rete: contatore in kWh (opzionale)": "Ins Netz eingespeiste Energie: Zähler in kWh (optional)", "Energia in carica: contatore in kWh (opzionale)": "Geladene Energie: Zähler in kWh (optional)", "Energia in scarica: contatore in kWh (opzionale)": "Entladene Energie: Zähler in kWh (optional)", "I contatori di energia (kWh) devono essere sensori con totale che cresce (state_class total_increasing o total), registrati da Home Assistant. Con un contatore configurato, il popup mostra l'energia per giorno, settimana, mese e anno.": "Energiezähler (kWh) müssen Sensoren mit stetig steigender Summe sein (state_class total_increasing oder total), die von Home Assistant aufgezeichnet werden. Ist ein Zähler gesetzt, zeigt das Popup die Energie pro Tag, Woche, Monat und Jahr.", "MPPT · ENERGIA TOTALE": "MPPT · GESAMTENERGIE", "SOMMA DEGLI {0} MPPT": "SUMME DER {0} MPPT", "BATTERIE · ENERGIA TOTALE": "BATTERIEN · GESAMTENERGIE", "SOMMA DELLE 2 BATTERIE": "SUMME DER 2 BATTERIEN", "Energia totale MPPT": "MPPT-Gesamtenergie", "Energia totale batterie": "Batterie-Gesamtenergie", "Energia prodotta totale di tutti gli MPPT: contatore in kWh (opzionale, con 2 o più MPPT)": "Gesamte erzeugte Energie aller MPPT: Zähler in kWh (optional, ab 2 MPPT)", "Energia in carica totale delle due batterie: contatore in kWh (opzionale)": "Gesamte Ladeenergie der beiden Batterien: Zähler in kWh (optional)", "Energia in scarica totale delle due batterie: contatore in kWh (opzionale)": "Gesamte Entladeenergie der beiden Batterien: Zähler in kWh (optional)", "Se hai un solo contatore che somma tutti gli MPPT, mettilo qui: sul punto dove le linee si uniscono compare un pallino che apre l'energia per giorno, settimana, mese e anno. Con un solo MPPT usa il campo qui sopra.": "Wenn du nur einen Zähler hast, der alle MPPT summiert, trage ihn hier ein: Am Punkt, an dem die Linien zusammenlaufen, erscheint ein kleiner Punkt, der die Energie pro Tag, Woche, Monat und Jahr öffnet. Bei nur einem MPPT nutze das Feld oben.", "Se hai un solo contatore che somma le due batterie, mettilo nei due campi «totale»: sul punto dove le linee delle batterie si uniscono compare un pallino che apre l'energia entrata e uscita. Con una sola batteria usa i campi della Batteria 1.": "Wenn du nur einen Zähler hast, der beide Batterien summiert, trage ihn in die beiden «Gesamt»-Felder ein: Am Punkt, an dem die Batterielinien zusammenlaufen, erscheint ein kleiner Punkt, der die eingehende und ausgehende Energie öffnet. Bei nur einer Batterie nutze die Felder der Batterie 1.", "AUTO {0}": "AUTO {0}", "Nome del SOC 1 (es. Renault 5)": "Name von SOC 1 (z. B. Renault 5)", "Carica della seconda auto in % (opzionale)": "Ladestand des zweiten Autos in % (optional)", "Nome del SOC 2": "Name von SOC 2", "Carica della terza auto in % (opzionale)": "Ladestand des dritten Autos in % (optional)", "Nome del SOC 3": "Name von SOC 3", "Con più di un SOC il popup mostra una scheda per ciascuno (con il nome che scegli) e sulla tile i valori si alternano ogni 5 secondi con la dicitura AUTO 1, AUTO 2, AUTO 3.": "Bei mehreren SOC zeigt das Popup für jeden einen Reiter (mit dem gewählten Namen), und auf der Kachel wechseln die Werte alle 5 Sekunden mit der Bezeichnung AUTO 1, AUTO 2, AUTO 3.", "SPEGNI": "AUSSCHALTEN", "ACCENDI": "EINSCHALTEN", "AVVIA": "STARTEN", "ACCESO": "AN", "INVIO COMANDO…": "BEFEHL WIRD GESENDET…", "Pulsante di comando nel popup": "Schaltfläche im Popup", "Entità da comandare (opzionale)": "Zu steuernde Entität (optional)", "Nome del pulsante": "Name der Schaltfläche", "Nome del pulsante quando è attivo": "Name der Schaltfläche, wenn aktiv", "Nel popup di questa utenza compare un pulsante per accendere o spegnere l'entità scelta (switch, luce, ecc.). Con button, input_button, script e scene il pulsante la avvia soltanto.": "Im Popup dieses Verbrauchers erscheint eine Schaltfläche zum Ein- oder Ausschalten der gewählten Entität (Switch, Licht usw.). Bei button, input_button, script und scene wird sie nur gestartet.", "Entità non disponibile o non valida": "Entität nicht verfügbar oder ungültig", "AGGIORNATO {0}": "AKTUALISIERT {0}", "{0} s fa": "vor {0} s", "{0} min fa": "vor {0} Min.", "{0} h {1} min fa": "vor {0} Std. {1} Min.", "Allerta entità": "Entitätswarnung", "MPPT": "MPPT", "Casa e utenze": "Haus und Verbraucher", "Mostra un triangolo giallo sul cerchio o riquadro dell'entità quando Home Assistant la segnala non disponibile (unavailable), sconosciuta (unknown), vuota o inesistente. Scegli le sezioni da controllare.": "Zeigt ein gelbes Dreieck am Kreis oder Feld der Entität, wenn Home Assistant sie als nicht verfügbar, unbekannt, leer oder nicht vorhanden meldet. Wähle die zu überwachenden Bereiche.", "+ Aggiungi bolletta": "+ Rechnung hinzufügen", "+ Aggiungi fascia oraria": "+ Zeitband hinzufügen", "A fasce": "Nach Zeitbändern", "A fine periodo, a questo ritmo:": "Zum Periodenende, bei diesem Tempo:", "Accisa": "Verbrauchsteuer", "Accisa (€/kWh)": "Verbrauchsteuer (€/kWh)", "Al (escluso)": "Bis (ausgenommen)", "Alle ore": "Bis Uhr", "Altre voci": "Weitere Posten", "Apri bollette": "Rechnungen öffnen", "BOLLETTA": "RECHNUNG", "BOLLETTE": "RECHNUNGEN", "Bimestrale": "Zweimonatlich", "Biorario": "Zwei-Zeitbänder", "COSTO MEDIO": "DURCHSCHNITTSKOSTEN", "Calcolo bolletta": "Rechnungsberechnung", "Canone TV": "TV-Gebühr", "Canone TV (€/mese)": "TV-Gebühr (€/Monat)", "Canone TV (€/anno, 10 rate gen–ott)": "TV-Gebühr (€/Jahr, 10 Raten Jan–Okt)", "Costi e bolletta": "Kosten und Rechnung", "Dal": "Von", "Dalle ore": "Ab Uhr", "Data di partenza del calcolo (inizio di un periodo di fatturazione)": "Startdatum der Berechnung (Beginn einer Abrechnungsperiode)", "Domenica e festivi": "Sonntag und Feiertage", "ENERGIA IMMESSA IN RETE": "INS NETZ EINGESPEISTE ENERGIE", "Energia": "Energie", "Energia (kWh)": "Energie (kWh)", "F23": "F23", "Fascia": "Zeitband", "Fatturazione": "Abrechnung", "GIORNO {0}/{1}": "TAG {0}/{1}", "Giorni": "Tage", "Giorno": "Tag", "IMMESSI OGGI": "HEUTE EINGESPEIST", "IVA (%)": "MwSt. (%)", "IVA {0} %": "MwSt. {0} %", "Imposta il prezzo nell'editor": "Preis im Editor festlegen", "Lun–Sab": "Mo–Sa", "Lun–Ven": "Mo–Fr", "Massimo {0} bollette (un anno).": "Höchstens {0} Rechnungen (ein Jahr).", "Mensile": "Monatlich", "Mostra il calcolo della bolletta": "Rechnungsberechnung anzeigen", "Mostra ricavo energia immessa": "Erlös aus eingespeister Energie anzeigen", "Nessuna bolletta nello storico. Aggiungile dall'editor della card (Costi e bolletta).": "Keine Rechnungen im Verlauf. Füge sie im Karteneditor hinzu (Kosten und Rechnung).", "Notte e festivi": "Nacht und Feiertage", "Orari": "Zeiten", "Orari delle fasce": "Zeiten der Zeitbänder", "Orari interi (0–24). Quello che non rientra nelle fasce indicate va all'ultima fascia: {0}. I festivi nazionali contano come domenica.": "Ganze Stunden (0–24). Alles außerhalb der angegebenen Zeitbänder gehört zum letzten Zeitband: {0}. Nationale Feiertage zählen als Sonntag.", "PRELIEVO PER FASE": "BEZUG PRO PHASE", "PROSSIMA BOLLETTA · STIMA IN TEMPO REALE": "NÄCHSTE RECHNUNG · ECHTZEIT-SCHÄTZUNG", "Per la stima della bolletta scegli il contatore dell'energia prelevata della Rete (Fonti e casa).": "Für die Rechnungsschätzung den Zähler der aus dem Netz bezogenen Energie wählen (Quellen und Haus).", "Personalizzati": "Benutzerdefiniert", "Potenza impegnata (kW)": "Vertragsleistung (kW)", "Prezzi": "Preise", "Prezzo energia (€/kWh)": "Energiepreis (€/kWh)", "Prezzo energia immessa in rete (€/kWh)": "Preis der ins Netz eingespeisten Energie (€/kWh)", "Prezzo fisso": "Festpreis", "Prezzo {0} (€/kWh)": "Preis {0} (€/kWh)", "Quota fissa": "Grundgebühr", "Quota fissa (€/mese)": "Grundgebühr (€/Monat)", "Quota potenza": "Leistungspreis", "Quota potenza (€/kW al mese)": "Leistungspreis (€/kW pro Monat)", "RICAVO": "ERLÖS", "Rete e oneri": "Netz und Abgaben", "Rete e oneri (€/kWh)": "Netz und Abgaben (€/kWh)", "Ricavo energia immessa": "Erlös aus eingespeister Energie", "STORICO · ULTIMI 12 MESI · {0} BOLLETTE": "VERLAUF · LETZTE 12 MONATE · {0} RECHNUNGEN", "Sabato": "Samstag", "Serve il contatore dell'energia immessa nella Rete (Fonti e casa). Sotto il cerchio Rete compaiono i kWh immessi oggi e nel popup della Rete il ricavo.": "Benötigt den Zähler der ins Netz eingespeisten Energie (Quellen und Haus). Unter dem Netz-Kreis erscheinen die heute eingespeisten kWh, im Netz-Popup der Erlös.", "Serve il contatore dell'energia prelevata della Rete (Fonti e casa). Il ricavo dell'energia immessa non fa parte della bolletta.": "Benötigt den Zähler der aus dem Netz bezogenen Energie (Quellen und Haus). Der Erlös aus eingespeister Energie ist nicht Teil der Rechnung.", "Standard (ARERA)": "Standard (ARERA)", "Standard: F1 lun–ven 8–19; F2 lun–ven 7–8 e 19–23, sabato 7–23; F3 il resto (notte, domenica e festivi).": "Standard: F1 Mo–Fr 8–19; F2 Mo–Fr 7–8 und 19–23, Samstag 7–23; F3 der Rest (Nacht, Sonntag und Feiertage).", "Standard: F1 lun–ven 8–19; F23 il resto (sera, notte, sabato, domenica e festivi).": "Standard: F1 Mo–Fr 8–19; F23 der Rest (Abend, Nacht, Samstag, Sonntag und Feiertage).", "Standard: giorno lun–sab 7–23; notte e festivi il resto.": "Standard: Tag Mo–Sa 7–23; Nacht und Feiertage der Rest.", "Storico bollette": "Rechnungsverlauf", "TOTALE 12 MESI": "SUMME 12 MONATE", "Tipo di contratto": "Vertragsart", "Totale bolletta": "Rechnungssumme", "Totale da pagare": "Zu zahlender Betrag", "Tutti i giorni": "Jeden Tag", "Valuta": "Währung", "al giorno": "pro Tag", "finora": "bisher", "giorno {0} di {1}": "Tag {0} von {1}", "nel periodo": "im Zeitraum", "per kWh, tutto compreso": "pro kWh, alles inklusive", "prima bolletta dello storico": "erste Rechnung im Verlauf", "rispetto alla precedente": "gegenüber der vorherigen", "{0} bollette": "{0} Rechnungen", "CARICHI": "LASTEN", "Percentuale dei carichi sul totale delle uscite degli inverter (invece che sull'inverter che li alimenta)": "Prozentanteil der Lasten an der Summe aller Wechselrichter-Ausgänge (statt am speisenden Wechselrichter)", "RESET": "ZURÜCKSETZEN", "Pizzica per zoomare · doppio tocco = reset": "Zum Zoomen zusammenziehen · Doppeltippen = zurücksetzen", "Trascina per ingrandire · doppio click = reset": "Zum Vergrößern ziehen · Doppelklick = zurücksetzen", "Trascina la barra per scorrere nel tempo.": "Balken ziehen, um durch die Zeit zu scrollen.", "Carichi trifase": "Drehstromverbraucher", "CARICHI TRIFASE": "DREHSTROMVERBRAUCHER", "CARICHI 3F": "3P-VERBRAUCHER", "Carico trifase": "Drehstromverbraucher", "CARICO TRIFASE": "DREHSTROMVERBRAUCHER", "Stimato: totale diviso 3": "Geschätzt: Summe geteilt durch 3", "Totale: L1 + L2 + L3": "Summe: L1 + L2 + L3", "Totale: sensore totale": "Summe: Gesamtsensor", "Totale: somma dei carichi": "Summe: Summe der Verbraucher", "{0} carico alimentato da L1 + L2 + L3": "{0} Verbraucher an L1 + L2 + L3", "{0} carichi alimentati da L1 + L2 + L3": "{0} Verbraucher an L1 + L2 + L3", "Nessun carico trifase inserito": "Keine Drehstromverbraucher eingetragen", "TOTALE · {0} MPPT": "GESAMT · {0} MPPT", "SOMMA DEI 3 SENSORI L1 + L2 + L3": "SUMME DER 3 SENSOREN L1 + L2 + L3", "SENSORE TOTALE": "GESAMTSENSOR", "SOMMA DEI CARICHI INSERITI": "SUMME DER EINGETRAGENEN VERBRAUCHER", "Grafico per fase non disponibile: imposta i 3 sensori di potenza L1 · L2 · L3 dei carichi trifase per vederlo.": "Diagramm pro Phase nicht verfügbar: Lege die 3 Leistungssensoren L1 · L2 · L3 der Drehstromverbraucher fest, um es zu sehen.", "SENSORI L1 · L2 · L3 DEL CARICO": "SENSOREN L1 · L2 · L3 DES VERBRAUCHERS", "SOLO SENSORE TOTALE · FASI STIMATE": "NUR GESAMTSENSOR · PHASEN GESCHÄTZT", "Grafici per fase non disponibili: imposta i sensori di potenza L1 · L2 · L3 di questo carico per vederli.": "Diagramme pro Phase nicht verfügbar: Lege die Leistungssensoren L1 · L2 · L3 dieses Verbrauchers fest, um sie zu sehen.", "CARICHI · TOTALE": "VERBRAUCHER · GESAMT", "PER FASE: CASA + QUOTA CARICHI 3F": "PRO PHASE: HAUS + ANTEIL 3P-VERBRAUCHER", "PER FASE: CASA 1 · CASA 2 · CASA 3": "PRO PHASE: HAUS 1 · HAUS 2 · HAUS 3", "Per i grafici per fase servono i sensori Casa di tutti e 3 gli inverter.": "Für Diagramme pro Phase braucht es die Haus-Sensoren aller 3 Wechselrichter.", "QUOTA CARICHI 3F SU L{0}": "ANTEIL 3P-VERBRAUCHER AUF L{0}", "FASE L{0}": "PHASE L{0}", "INDIETRO": "ZURÜCK", "Dettaglio fase L{0}": "Detail Phase L{0}", "POTENZA TOTALE": "GESAMTLEISTUNG", "MASSIMO 24 ORE": "MAX 24 STUNDEN", "MASSIMO 7 GIORNI": "MAX 7 TAGE", "ENERGIA 24 ORE": "ENERGIE 24 STUNDEN", "ENERGIA 7 GIORNI": "ENERGIE 7 TAGE", "Nessun dato": "Keine Daten", "CONTATORI L1 + L2 + L3": "ZÄHLER L1 + L2 + L3", "DA CONTATORE": "VOM ZÄHLER", "STIMATA DALLA POTENZA": "AUS DER LEISTUNG GESCHÄTZT", "RICAVATA DAL CONTATORE TOTALE": "AUS DEM GESAMTZÄHLER ABGELEITET", "IN PARTE STIMATA DALLA POTENZA": "TEILWEISE AUS DER LEISTUNG GESCHÄTZT", "CONTATORE CASA + 3F RICAVATA DAL TOTALE": "HAUSZÄHLER + 3P AUS GESAMT ABGELEITET", "CONTATORI CASE + CARICHI 3F": "HAUSZÄHLER + 3P-VERBRAUCHER", "CONTATORI DELLE 3 CASE": "ZÄHLER DER 3 HÄUSER", "CONTATORE CASA {0} + CONTATORE 3F L{0}": "ZÄHLER HAUS {0} + 3P-ZÄHLER L{0}", "CONTATORE CASA {0}": "ZÄHLER HAUS {0}", "Uscita inverter": "Wechselrichterausgang", "Potenza in uscita dell'inverter (opzionale: se vuoto la calcolo dai flussi)": "Ausgangsleistung des Wechselrichters (optional: wenn leer, berechne ich sie aus den Flüssen)", "Potenza L{0} (opzionale)": "Leistung L{0} (optional)", "Energia L{0}: contatore in kWh (opzionale)": "Energie L{0}: Zähler in kWh (optional)", "Carichi trifase ({0}/{1})": "Drehstromverbraucher ({0}/{1})", "Carichi alimentati da tutte e 3 le fasi (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3): servono 3 inverter. Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Verbraucher an allen 3 Phasen (L1 = Wechselrichter 1, L2 = Wechselrichter 2, L3 = Wechselrichter 3): Es braucht 3 Wechselrichter. Regel: Wenn Summe und einzelne Phasen gesetzt sind, nutzt die Karte die Phasen (genauer). Leistung: ohne Sensoren summiere ich die Verbraucher unten. Energie einer Phase: Fehlt ihr Zähler, leite ich sie aus dem Gesamtzähler ab; fehlt auch dieser, schätze ich sie aus der Leistung.", "Potenza ed energia totali (opzionali)": "Gesamtleistung und -energie (optional)", "Potenza totale (un sensore)": "Gesamtleistung (ein Sensor)", "Energia totale: contatore in kWh (opzionale)": "Gesamtenergie: Zähler in kWh (optional)", "Carichi ({0}/{1})": "Verbraucher ({0}/{1})", "Nessun carico trifase. Il cerchio compare anche senza carichi, se imposti il sensore totale o i 3 sensori di fase.": "Keine Drehstromverbraucher. Der Kreis erscheint auch ohne Verbraucher, wenn der Gesamtsensor oder die 3 Phasensensoren gesetzt sind.", "+ Aggiungi carico trifase": "+ Drehstromverbraucher hinzufügen", "Potenza totale (W o kW)": "Gesamtleistung (W oder kW)", "Percentuale delle utenze sul totale dell'impianto (3 case + carichi trifase) invece che sulla casa a cui sono collegate": "Anteil der Verbraucher an der Gesamtanlage (3 Häuser + Drehstromverbraucher) statt am Haus, an dem sie hängen", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla casa)": "Anteil der nicht überwachten Verbraucher an der Gesamtanlage (statt am Haus)", "Basso": "Niedrig", "Medio": "Mittel", "Buono": "Gut", "Ottimo": "Sehr gut", "Molto basso": "Sehr niedrig", "RENDIMENTO {0} % DI {1}": "ERTRAG {0} % VON {1}", "UPS {0}": "USV {0}", "Zona {0}": "Zone {0}", "{0} carico · da L1 + L2 + L3": "{0} Verbraucher · an L1 + L2 + L3", "{0} carichi · da L1 + L2 + L3": "{0} Verbraucher · an L1 + L2 + L3", "solo sensori L1 · L2 · L3": "nur Sensoren L1 · L2 · L3", "solo sensore totale": "nur Gesamtsensor", "USCITA UPS": "USV-AUSGANG", "Rete Enel trifase": "Drehstromnetz", "non mon. {0} · {1} %": "n. erf. {0} · {1} %", "Uscita trifase": "Drehstromausgang", "INVERTER TRIFASE": "DREHSTROM-WR", "Uscita per fase": "Ausgang pro Phase", "BARRA L1 · L2 · L3": "SAMMELSCHIENE L1 · L2 · L3", "INVERTER TRIFASE · 3 ZONE (L1 · L2 · L3) + USCITA TRIFASE": "DREHSTROM-WECHSELRICHTER · 3 ZONEN (L1 · L2 · L3) + DREHSTROMAUSGANG", "Non monitorati · {0} %": "Nicht erfasst · {0} %", "LOAD · INV. {0}": "LOAD · WR {0}", "UPS · INV. {0}": "USV · WR {0}", "USCITA UPS (BACKUP)": "USV-AUSGANG (BACKUP)", "PER FASE: ZONA + QUOTA CARICHI 3F": "PRO PHASE: ZONE + ANTEIL 3P-VERBRAUCHER", "PER FASE: ZONA 1 · ZONA 2 · ZONA 3": "PRO PHASE: ZONE 1 · ZONE 2 · ZONE 3", "PER FASE: CASA + UPS + QUOTA CARICHI 3F": "PRO PHASE: HAUS + USV + ANTEIL 3P-VERBRAUCHER", "PER FASE: CASA + UPS DI OGNI INVERTER": "PRO PHASE: HAUS + USV JEDES WECHSELRICHTERS", "Per i grafici per fase servono i sensori di tutte e 3 le zone.": "Für Diagramme pro Phase braucht es die Sensoren aller 3 Zonen.", "Con l’uscita UPS serve anche il suo sensore.": "Mit dem USV-Ausgang braucht es auch dessen Sensor.", "INVERTER TRIFASE · USCITA": "DREHSTROM-WR · AUSGANG", "SENSORI DI USCITA L1 · L2 · L3": "AUSGANGSSENSOREN L1 · L2 · L3", "SENSORE DI USCITA TOTALE": "GESAMT-AUSGANGSSENSOR", "Grafico per fase non disponibile: imposta i 3 sensori di uscita L1 · L2 · L3 dell'inverter per vederlo.": "Diagramm pro Phase nicht verfügbar: Lege die 3 Ausgangssensoren L1 · L2 · L3 des Wechselrichters fest, um es zu sehen.", "USCITA L{0}": "AUSGANG L{0}", "USCITA": "AUSGANG", "Potenza di picco delle stringhe di questo MPPT (Wp, opzionale: serve per il rendimento)": "Spitzenleistung der Strings dieses MPPT (Wp, optional: für den Ertrag)", "Potenza di picco (Wp, opzionale: serve per il rendimento)": "Spitzenleistung (Wp, optional: für den Ertrag)", "es. 3200": "z. B. 3200", "Fasi della rete (inverter trifase, opzionali)": "Netzphasen (Drehstrom-Wechselrichter, optional)", "Potenza prelevata L{0} (W o kW)": "Bezogene Leistung L{0} (W oder kW)", "Senza il sensore totale la potenza di rete è la somma delle 3 fasi.": "Ohne Gesamtsensor ist die Netzleistung die Summe der 3 Phasen.", "Scegli l'inverter: ognuno ha le sue impostazioni, i suoi interruttori e le sue letture. La password è una sola per tutti.": "Wähle den Wechselrichter: Jeder hat seine eigenen Einstellungen, Schalter und Messwerte. Das Passwort gilt für alle.", "{0} voce": "{0} Eintrag", "{0} voci": "{0} Einträge", "Il riquadro {0} è cliccabile e apre queste impostazioni.": "Das Feld {0} ist anklickbar und öffnet diese Einstellungen.", "Il riquadro {0} non è cliccabile: aggiungi almeno una voce con la sua entità.": "Das Feld {0} ist nicht anklickbar: Füge mindestens einen Eintrag mit seiner Entität hinzu.", "Abilita l'uscita UPS (backup) dell'inverter": "USV-Ausgang (Backup) des Wechselrichters aktivieren", "Potenza dell'uscita UPS (W o kW)": "Leistung des USV-Ausgangs (W oder kW)", "Energia dell'uscita UPS: contatore in kWh (opzionale)": "Energie des USV-Ausgangs: Zähler in kWh (optional)", "La differenza tra il sensore dell'uscita UPS e la somma delle sue utenze diventa «Carichi non monitorati». Senza sensore la potenza UPS è la somma delle utenze. Il riquadro inverter mostra LOAD + UPS; se la casa non ha il suo sensore la calcolo togliendo l'UPS.": "Die Differenz zwischen dem Sensor des USV-Ausgangs und der Summe seiner Verbraucher wird zu „Nicht erfasste Lasten“. Ohne Sensor ist die USV-Leistung die Summe der Verbraucher. Das Wechselrichterfeld zeigt LOAD + USV; hat das Haus keinen eigenen Sensor, berechne ich es ohne die USV.", "Utenze UPS ({0}/{1})": "USV-Verbraucher ({0}/{1})", "+ Aggiungi utenza UPS": "+ USV-Verbraucher hinzufügen", "Uscita UPS (backup)": "USV-Ausgang (Backup)", "Da {0} % fino a (%)": "Von {0} % bis (%)", "+ Aggiungi fascia": "+ Bereich hinzufügen", "Personalizza colori, nomi e soglie": "Farben, Namen und Schwellen anpassen", "La metà superiore del bordo di ogni cerchio MPPT diventa un indicatore: rendimento = potenza attuale ÷ potenza di picco dell'MPPT (Wp, nel campo dell'MPPT). Le fasce restano visibili tenui e si accendono fino al rendimento attuale, ognuna col suo colore; la percentuale è scritta nel cerchio.": "Die obere Hälfte des Rands jedes MPPT-Kreises wird zur Anzeige: Ertrag = aktuelle Leistung ÷ Spitzenleistung des MPPT (Wp, im Feld des MPPT). Die Bereiche bleiben schwach sichtbar und leuchten bis zum aktuellen Ertrag auf, jeder in seiner Farbe; der Prozentwert steht im Kreis.", "Mostra il bordo a fasce sui cerchi MPPT": "Bereichsrand an den MPPT-Kreisen anzeigen", "Numero di fasce": "Anzahl der Bereiche", "4 fasce (predefinite)": "4 Bereiche (Standard)", "3 fasce": "3 Bereiche", "5 fasce": "5 Bereiche", "Inverter trifase: uscita e zone": "Drehstrom-Wechselrichter: Ausgang und Zonen", "Un solo inverter trifase: ogni fase d'uscita (L1, L2, L3) alimenta una zona con le sue utenze; i carichi trifase prendono tutte e tre le fasi. Solare, batteria e rete sono nella sezione «Fonti e casa».": "Ein einziger Drehstrom-Wechselrichter: Jede Ausgangsphase (L1, L2, L3) versorgt eine Zone mit ihren Verbrauchern; Drehstromverbraucher nutzen alle drei Phasen. Solar, Batterie und Netz stehen im Abschnitt „Quellen und Haus“.", "Uscita inverter (opzionale)": "Wechselrichterausgang (optional)", "Potenza totale in uscita (W o kW)": "Gesamte Ausgangsleistung (W oder kW)", "Potenza in uscita L{0} (W o kW)": "Ausgangsleistung L{0} (W oder kW)", "Senza sensori l'uscita di ogni fase è la sua zona più la quota dei carichi trifase.": "Ohne Sensoren ist der Ausgang jeder Phase ihre Zone plus der Anteil der Drehstromverbraucher.", "Zona {0} · fase L{0}": "Zone {0} · Phase L{0}", "Consumo della zona (W o kW, opzionale: se vuoto sommo le utenze)": "Verbrauch der Zone (W oder kW, optional: wenn leer, summiere ich die Verbraucher)", "Carichi sull'uscita trifase dell'inverter (prendono L1, L2 e L3).": "Verbraucher am Drehstromausgang des Wechselrichters (sie nutzen L1, L2 und L3).", "Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.": "Regel: Wenn Summe und einzelne Phasen gesetzt sind, nutzt die Karte die Phasen (genauer). Leistung: ohne Sensoren summiere ich die Verbraucher unten. Energie einer Phase: Fehlt ihr Zähler, leite ich sie aus dem Gesamtzähler ab; fehlt auch dieser, schätze ich sie aus der Leistung.", "Inverter trifase (3 zone, una per fase, + uscita trifase)": "Drehstrom-Wechselrichter (3 Zonen, eine pro Phase, + Drehstromausgang)", "Percentuale delle utenze sul totale dell'impianto (invece che sulla zona)": "Anteil der Verbraucher an der Gesamtanlage (statt an der Zone)", "Percentuale dei carichi non monitorati sul totale dell'impianto (invece che sulla zona)": "Anteil der nicht erfassten Verbraucher an der Gesamtanlage (statt an der Zone)", "Percentuale delle utenze UPS riferita a": "Anteil der USV-Verbraucher bezogen auf", "Sola linea UPS dell'inverter": "Nur die USV-Leitung des Wechselrichters", "Tutte le uscite UPS": "Alle USV-Ausgänge", "Totale dell'impianto di casa": "Gesamte Hausanlage", "Uscita UPS": "USV-Ausgang", "Fasce di rendimento MPPT": "MPPT-Ertragsbereiche", "Inverter FV {0}": "PV-Wechselrichter {0}", "UPS": "USV", "Su cosa calcolare le percentuali mostrate.": "Worauf sich die angezeigten Prozentwerte beziehen.", "Su cosa calcolare le percentuali mostrate. Il ramo LOAD (Casa) comprende la sua quota dei carichi trifase.": "Worauf sich die angezeigten Prozentwerte beziehen. Der LOAD-Zweig (Haus) enthält seinen Anteil der Drehstromverbraucher.", "Su cosa calcolare le percentuali mostrate. Ogni zona comprende la sua quota dei carichi trifase.": "Worauf sich die angezeigten Prozentwerte beziehen. Jede Zone enthält ihren Anteil der Drehstromverbraucher.", "Percentuale delle utenze LOAD (Casa) riferita a": "Anteil der LOAD-Verbraucher (Haus) bezogen auf", "Percentuale dei carichi trifase riferita a": "Anteil der Drehstromverbraucher bezogen auf", "Percentuale dei non monitorati LOAD (Casa) riferita a": "Anteil der nicht erfassten LOAD-Verbraucher (Haus) bezogen auf", "Percentuale dei non monitorati UPS riferita a": "Anteil der nicht erfassten USV-Verbraucher bezogen auf", "Percentuale delle utenze riferita a": "Anteil der Verbraucher bezogen auf", "Percentuale dei non monitorati riferita a": "Anteil der nicht erfassten Verbraucher bezogen auf", "Solo il ramo LOAD dell'inverter": "Nur der LOAD-Zweig des Wechselrichters", "Tutti i rami LOAD": "Alle LOAD-Zweige", "Ramo LOAD + linea UPS dello stesso inverter": "LOAD-Zweig + USV-Leitung desselben Wechselrichters", "Tutti i rami LOAD + tutte le linee UPS": "Alle LOAD-Zweige + alle USV-Leitungen", "Solo la linea UPS dell'inverter": "Nur die USV-Leitung des Wechselrichters", "Tutte le linee UPS": "Alle USV-Leitungen", "Linea UPS + ramo LOAD dello stesso inverter": "USV-Leitung + LOAD-Zweig desselben Wechselrichters", "Tutte le linee UPS + tutti i rami LOAD": "Alle USV-Leitungen + alle LOAD-Zweige", "Solo il ramo LOAD (Casa)": "Nur der LOAD-Zweig (Haus)", "Ramo LOAD + uscita UPS": "LOAD-Zweig + USV-Ausgang", "Solo l'uscita UPS": "Nur der USV-Ausgang", "Uscita UPS + ramo LOAD": "USV-Ausgang + LOAD-Zweig", "Solo la zona": "Nur die Zone", "Tutte le zone": "Alle Zonen"}
};
function fvUiLang(cfgLang, hass) {
  let l = cfgLang && cfgLang !== 'auto' ? String(cfgLang) : String((hass && ((hass.locale && hass.locale.language) || hass.language)) || (typeof navigator !== 'undefined' && navigator.language) || 'en');
  l = l.slice(0, 2).toLowerCase(); return FV_UI.indexOf(l) >= 0 ? l : 'en';
}
function fvTr(l, s, a) {
  let r = l !== 'it' && FV_TR[l] && Object.prototype.hasOwnProperty.call(FV_TR[l], s) ? FV_TR[l][s] : s;
  if (a && a.length) r = r.replace(/\{(\d+)\}/g, (m, i) => (a[+i] == null ? '' : a[+i]));
  return r;
}

const FV_P = {
  sol: 'M12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  rete: 'M8 21l4-18 4 18M6 8h12M5 13h14M9.3 13l5.4 8M14.7 13l-5.4 8',
  bat: 'M7 6h10v15H7zM10 3h4v3h-4zM9.5 11h5M9.5 15h5',
  casa: 'M3 11l9-8 9 8M5 9.5V21h14V9.5',
  inv: 'M5 4h14v16H5zM8 9h8M8 15c1.3-2 2.7-2 4 0s2.7 2 4 0',
  fan: 'M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 10c0-4 1-6 3-6s2 3-1 5M14 12c4 0 6 1 6 3s-3 2-5-1M12 14c0 4-1 6-3 6s-2-3 1-5M10 12c-4 0-6-1-6-3s3-2 5 1',
  wash: 'M5 3h14v18H5zM5 7h14M8 14a4 4 0 1 0 8 0a4 4 0 1 0-8 0M8 5h1',
  kitchen: 'M4 11h16M5 11v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7M9 8V5M15 8V5M12 8V4',
  pc: 'M4 5h16v11H4zM2 19h20M10 16v3M14 16v3',
  plug: 'M9 2v5M15 2v5M7 7h10v4a5 5 0 0 1-10 0zM12 16v6',
  tv: 'M3 6h18v12H3zM8 21h8M12 18v3',
  car: 'M5 13l2-5h10l2 5M4 13h16v5H4zM7 18v2M17 18v2',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z',
  flame: 'M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-6 1-9z',
  snow: 'M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9',
  drop: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  pump: 'M4 12h10M14 8l4 4-4 4M4 7v10',
  heater: 'M5 5h14v14H5zM9 8v8M12 8v8M15 8v8',
  gauge: 'M4 18a8 8 0 1 1 16 0M12 18l4-6',
  lock: 'M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3',
  chev: 'M6 9l6 6 6-6',
  x: 'M6 6l12 12M18 6L6 18',
  warn: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  ups: 'M3 7h14v10H3zM17 10h3v4h-3M11 8.5l-3 4h4l-3 4',
};
const FV_ICONS = [['bolt', 'Fulmine'], ['fan', 'Ventola'], ['wash', 'Lavatrice'], ['kitchen', 'Cucina'], ['pc', 'Computer'], ['plug', 'Presa'], ['tv', 'Televisore'], ['car', 'Auto'], ['bulb', 'Luce'], ['flame', 'Caldaia'], ['snow', 'Clima'], ['drop', 'Acqua'], ['pump', 'Pompa'], ['heater', 'Stufa'], ['inv', 'Inverter'], ['casa', 'Casa'], ['gauge', 'Contatore']];
const FV_COL = { sol: '#ffb43a', rete: '#6f9bff', bat: '#2ee87a', casa: '#5fd0ff', ind: '#b28cff', axp: '#ff8a5c', red: '#ff5a5a', ups: '#33e0c8' };
/* colori delle 3 fasi dei carichi trifase (L1, L2, L3) */
const FV_PC = ['#c6f432', '#f040ff', '#4d5bff'];
const FV_MAX_T3 = 8;
/* inverter trifase: fino a 8 utenze per zona (una zona per fase) e fino a 6 carichi sull'uscita trifase */
const FV_MAX_ZONE = 8;
const FV_MAX_T3_TRI = 6;
const FV_RANGES = { '24h': { label: '24 H', ms: 864e5, stats: false }, '7g': { label: '7 G', ms: 7 * 864e5, stats: true }, '30g': { label: '30 G', ms: 30 * 864e5, stats: true } };
const FV_MAX_LOADS = 10;
const FV_MAX_IND = 18;
const FV_MAX_SERIES = 6;
const FV_MAX_INV = 3;
const FV_MAX_LOADS_INV = 12;
const FV_MAX_SUB = 6;
/* uscita UPS (backup) dell'inverter: utenze proprie, ognuna con fino a FV_MAX_SUB sottoutenze */
const FV_MAX_UPS = 8;
const FV_MAX_UPS_INV = 12;
/* rendimento MPPT: fasce predefinite (fino a quale % arriva la fascia, colore, nome); la prima parte da 0 */
const FV_MB = {
  3: [[40, '#ff5a5a', 'Basso'], [75, '#ffd24a', 'Medio'], [100, '#2ee87a', 'Buono']],
  4: [[30, '#ff5a5a', 'Basso'], [55, '#ffb43a', 'Medio'], [80, '#d4f046', 'Buono'], [100, '#2ee87a', 'Ottimo']],
  5: [[15, '#ff3b5c', 'Molto basso'], [35, '#ff8a5c', 'Basso'], [60, '#ffd24a', 'Medio'], [85, '#9be15d', 'Buono'], [100, '#2ee87a', 'Ottimo']],
};
const FV_MAX_MB = 6;
function fvMbPreset(n) { return (FV_MB[n] || FV_MB[4]).map((x) => ({ to: x[0], color: x[1], name: x[2] })); }

const fvEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fvClamp = (v, a, b) => Math.min(b, Math.max(a, v));
/* voci vuote o non valide nelle liste (es. «- » senza niente nello YAML): si scartano, altrimenti mandano in errore tutta la card.
   Inverter e zone trifase contano per posizione (fase L1, L2, L3): una voce vuota diventa un oggetto vuoto, così le altre non cambiano posto. MPPT idem (non si toccano). */
const fvObjOk = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/* su cosa calcolare le % mostrate: line = solo il ramo di appartenenza, all = tutti i rami dello stesso tipo, inv = ramo + l'altra uscita dello stesso inverter, total = tutto l'impianto.
   Vecchie impostazioni: loads_pct_total / unmonitored_pct_total (spuntate = totale) e ups_pct ('' / all / total). In singolo restano line/inv, in trifase line/all. */
function fvPct(c) {
  c = c || {}; const md = c.mode === 'multi' ? 'multi' : c.mode === 'tri' ? 'tri' : 'single'; const V = ['line', 'all', 'inv', 'total'];
  const pick = (k, legacy) => { let v = c[k]; if (v === '' || v == null) v = legacy; if (!V.includes(v)) v = 'line'; if (md === 'tri') v = v === 'line' || v === 'inv' ? 'line' : 'all'; else if (md === 'single') v = v === 'line' || v === 'all' ? 'line' : 'inv'; return v; };
  const lt = c.loads_pct_total ? 'total' : 'line'; const ut = c.unmonitored_pct_total ? 'total' : 'line';
  return { l: pick('loads_pct', lt), u: pick('ups_pct', 'line'), t: c.t3_pct === 'total' || c.t3_pct === 'all' ? c.t3_pct : c.loads_pct_total ? 'total' : 'all', nl: pick('unmonitored_pct', ut), nu: pick('ups_unmonitored_pct', ut) };
}
function fvCleanLists(c) {
  if (!fvObjOk(c)) return c;
  const L = (o, k) => { if (fvObjOk(o) && Array.isArray(o[k])) o[k] = o[k].filter(fvObjOk); };
  const P = (o, k) => { if (fvObjOk(o) && Array.isArray(o[k])) o[k] = o[k].map((x) => (fvObjOk(x) ? x : {})); };
  const loads = (o, k) => { L(o, k); if (fvObjOk(o) && Array.isArray(o[k])) o[k].forEach((l) => L(l, 'sub_loads')); };
  const ax = (a) => ['controls', 'switches', 'readings'].forEach((k) => L(a, k));
  loads(c, 'loads'); L(c, 'indicators'); (Array.isArray(c.indicators) ? c.indicators : []).forEach((i) => L(i, 'thresholds'));
  ax(c.axpert); L(c.history, 'series'); loads(c.ups, 'loads'); L(c.three_phase, 'loads');
  if (fvObjOk(c.economy)) { L(c.economy.bill, 'history'); L(c.economy.bill, 'rules'); }
  P(c, 'inverters'); (Array.isArray(c.inverters) ? c.inverters : []).forEach((v) => { loads(v, 'loads'); ax(v.axpert); loads(v.ups, 'loads'); });
  if (fvObjOk(c.tri)) { P(c.tri, 'zones'); (Array.isArray(c.tri.zones) ? c.tri.zones : []).forEach((z) => loads(z, 'loads')); }
  return c;
}
/* decimali di un numero, anche in notazione esponenziale (1e-7): serve ad arrotondare i passi del pulsante +/− */
function fvDecs(x) { const s = String(x); const m = s.match(/^-?\d*(?:\.(\d+))?(?:e([+-]\d+))?$/i); if (!m) return 0; return Math.max(0, (m[1] || '').length - (m[2] ? +m[2] : 0)); }
const fvDomain = (id) => String(id || '').split('.')[0];
const fvIcon = (name, color, size, sw) => `<svg width="${size || 20}" height="${size || 20}" viewBox="0 0 24 24" fill="none" stroke="${color || 'currentColor'}" stroke-width="${sw || 1.7}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${FV_P[name] || FV_P.bolt}"/></svg>`;
const fvHex = (c, d) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : d);

/* colore di un valore secondo le soglie: base + righe «da X in su» */
function fvBands(ind, dflt) {
  const base = fvHex(ind && ind.color, dflt);
  const rows = ((ind && ind.thresholds) || []).map((r) => ({ f: parseFloat(String(r.value).replace(',', '.')), c: fvHex(r.color, base) })).filter((r) => isFinite(r.f)).sort((a, b) => a.f - b.f);
  return { base, rows, on: !(ind && ind.thresholds_off) && rows.length > 0 };
}
function fvColorOf(ind, x, dflt) {
  const b = fvBands(ind, dflt); if (!b.on || x == null || isNaN(x)) return b.base;
  let c = b.base; b.rows.forEach((r) => { if (x >= r.f) c = r.c; }); return c;
}

const FV_CSS = `
:host { display: block; }
* { box-sizing: border-box; }
.root { position: relative; min-height: 600px; padding: 26px 24px 36px; border-radius: 22px; overflow: hidden; color: #fff;
  font-family: 'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
  background: repeating-linear-gradient(0deg, rgba(255,255,255,.025) 0, rgba(255,255,255,.025) 1px, transparent 1px, transparent 4px),
    radial-gradient(800px 500px at 25% 40%, rgba(255,138,92,.09), transparent 60%), radial-gradient(900px 520px at 100% 0%, rgba(80,120,255,.14), transparent 60%), radial-gradient(700px 460px at 0% 100%, rgba(95,208,255,.08), transparent 60%), #06090f; }
.mono { font-family: 'IBM Plex Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace; }
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid #5fd0ff; outline-offset: 2px; }
.in { max-width: 1560px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
.head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px; }
.kick { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .2em; color: #5fd0ff; }
.h1 { font-size: 30px; font-weight: 700; margin-top: 2px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; max-width: 100%; }
.chip { padding: 10px 14px; border-radius: 999px; border: 1px solid; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .08em; max-width: 100%; box-sizing: border-box; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 520px) { .chip { padding: 9px 12px; font-size: 10.5px; letter-spacing: .04em; } }
.cols span { text-wrap: balance; }
.box { padding: 18px 20px; border-radius: 22px; border: 1px solid rgba(255,255,255,.1); background: linear-gradient(180deg, rgba(255,255,255,.05), rgba(255,255,255,.015)); }
.cols { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .2em; color: #ff8a5c; margin-bottom: 10px; }
.cols .lc { color: rgba(255,255,255,.6); letter-spacing: .08em; }
.fw { position: relative; width: 100%; }
.fw svg.flow { position: absolute; inset: 0; width: 100%; height: 100%; }
.fl { stroke-dasharray: 0 13; stroke-linecap: round; animation: fl 1s linear infinite; }
.nr .fl { stroke-dasharray: 0 10; }
@keyframes fl { to { stroke-dashoffset: -13; } }
.nr .fl { animation-name: fl2; }
@keyframes fl2 { to { stroke-dashoffset: -10; } }
@media (prefers-reduced-motion: reduce) { .fl { animation: none; stroke-dasharray: none; } .pop, .pop .sheet { transition: none !important; } }
.nd { position: absolute; transform: translate(-50%, -50%); }
.nd .unc { position: absolute; left: 50%; top: 100%; margin-top: 26px; transform: translateX(-50%); white-space: nowrap; padding: 2px 8px; border-radius: 999px; border: 1px solid rgba(255,111,181,.5); background: rgba(255,111,181,.1); font-size: 9.5px; color: #ff6fb5; pointer-events: none; }
.nr .nd .unc { font-size: 8px; margin-top: 18px; } .nd .unc.ul { left: -8px; transform: none; }
.ivb.tri { gap: 2px; } .ivb .ivp { padding: 0; border: 0; background: none; font: inherit; letter-spacing: .02em; color: #fff; cursor: pointer; white-space: nowrap; }
.nd .rg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.nd .c { width: 100%; height: 100%; border-radius: 50%; border: 1.5px solid; background: radial-gradient(circle at 50% 30%, rgba(255,255,255,.09), rgba(8,12,20,.97) 70%); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; }
.nd .v { font-size: 16px; font-weight: 600; white-space: nowrap; }
.nd .s { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; letter-spacing: .04em; white-space: nowrap; }
.nd .c:has(.zn) { overflow: hidden; }
.nd .c:has(.zn) { gap: 0; }
.nd .zn { position: relative; display: flex; flex-direction: column; align-items: center; width: 100%; flex: 1 1 0; min-height: 0; cursor: pointer; transition: background .15s; }
.nd .zt { justify-content: flex-end; gap: 1px; padding-bottom: 0; border-bottom: 1px solid rgba(255,255,255,.1); }
.nd .zb { justify-content: center; padding-bottom: 6%; }
.nd .zb .s { font-size: 13.5px; font-weight: 500; } .nr .nd .zb .s { font-size: 9.5px; letter-spacing: 0; }
.nd .zn:hover, .nd .zn.on { background: color-mix(in srgb, var(--zc) 16%, transparent); }
.nd .l { position: absolute; left: 50%; top: 100%; transform: translateX(-50%); margin-top: 7px; white-space: nowrap; font-size: 12.5px; color: rgba(255,255,255,.78); }
.nr .nd .v { font-size: 11.5px; } .nr .nd .s { font-size: 7px; letter-spacing: 0; } .nr .nd .l { font-size: 11px; margin-top: 4px; }
.nd .eco { position: absolute; left: 50%; top: calc(100% + 30px); transform: translateX(-50%); white-space: nowrap; pointer-events: none; display: flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; border: 1px solid #6ee7b7; background: rgba(8,12,20,.9); font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .06em; }
.nd .eco span { color: rgba(255,255,255,.6); } .nd .eco b { color: #6ee7b7; font-weight: 700; }
.nr .nd .eco { top: calc(100% + 22px); font-size: 8.5px; padding: 3px 10px; gap: 0; flex-direction: column; border-radius: 12px; line-height: 1.25; }
.bhint { font-size: 11px; color: rgba(255,255,255,.55); line-height: 1.4; }
.blrow { display: flex; justify-content: space-between; gap: 8px; padding: 5px 0; font-size: 12px; } .blbar { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; flex: 1; min-width: 0; height: 100%; background: transparent; border: 0; padding: 0; color: inherit; cursor: pointer; }
.ld { position: absolute; transform: translate(-50%, -50%); width: 24.167%; aspect-ratio: 290 / 64; border-radius: 16px; border: 1.5px solid; background: linear-gradient(90deg, rgba(178,140,255,.12), rgba(8,12,20,.97) 55%); display: flex; align-items: center; gap: 12px; padding: 0 16px; text-align: left; }
.ld .ic { width: 38px; height: 38px; flex: none; border-radius: 11px; border: 1px solid; display: flex; align-items: center; justify-content: center; }
.ld .tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ld .tx b { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld .tx i { font-style: normal; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; letter-spacing: .08em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld .vv { font-size: 17px; font-weight: 600; white-space: nowrap; }
.ld.cp { border-radius: 12px; gap: 9px; padding: 0 12px; } .ld.cp .ic { width: 28px; height: 28px; border-radius: 9px; } .ld.cp .tx { gap: 0; } .ld.cp .tx b { font-size: 12.5px; } .ld.cp .tx i { font-size: 8.5px; } .ld.cp .vv { font-size: 14px; }
.bw { position: absolute; inset: 0; border-radius: inherit; overflow: hidden; pointer-events: none; }
.wr { position: absolute; width: 22px; height: 20px; pointer-events: none; z-index: 3; filter: drop-shadow(0 0 6px rgba(255,210,74,.6)); overflow: visible; }
.wr.tr { right: -7px; top: -9px; } .wr.tl { left: -7px; top: -9px; } .wr.bl { left: -7px; bottom: -9px; }
.upd { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; letter-spacing: .1em; color: rgba(255,255,255,.4); }
.upd i { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.ld .bar { position: absolute; left: 0; bottom: 0; height: 3px; background: #b28cff; box-shadow: 0 0 10px #b28cff; }
.ldc { position: absolute; transform: translate(-50%, -50%); border: 0; background: none; padding: 0; margin: 0; cursor: pointer; color: #fff; font: inherit; }
.ldc .c { width: 100%; height: 100%; box-sizing: border-box; border-radius: 50%; border: 1.5px solid; background: radial-gradient(circle at 50% 30%, rgba(255,255,255,.09), rgba(8,12,20,.97) 70%); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; }
.ldc .v { font-size: 10.5px; font-weight: 600; white-space: nowrap; }
.ldc .l { position: absolute; left: 50%; top: 100%; transform: translateX(-50%); margin-top: 2px; line-height: 1.1; width: 84px; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9.5px; color: rgba(255,255,255,.72); }
.llist { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; margin-top: 14px; }
.llist .ld { position: relative; transform: none; width: auto; aspect-ratio: auto; min-height: 60px; padding: 8px 14px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(max(140px, calc((100% - 50px) / 6)), 1fr)); gap: 10px; }
.tiles.rings { grid-template-columns: repeat(auto-fit, minmax(max(130px, calc((100% - 50px) / 6)), 1fr)); }
.rt { position: relative; padding: 12px; border-radius: 16px; border: 1px solid; display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; }
.rw { position: relative; display: block; width: 100%; max-width: 132px; }
.rv { position: absolute; left: 0; right: 0; top: 53.57%; transform: translateY(-50%); text-align: center; font-size: 19px; font-weight: 600; white-space: nowrap; }
.rl { margin-top: -8px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .08em; color: rgba(255,255,255,.7); text-align: center; overflow-wrap: anywhere; }
.tile { padding: 14px 14px 12px; border-radius: 16px; border: 1px solid; display: flex; flex-direction: column; gap: 8px; text-align: left; min-width: 0; }
.tile .tl { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .12em; color: rgba(255,255,255,.72); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tile .tv { font-size: 26px; font-weight: 600; white-space: nowrap; }
.tile .tb { position: relative; width: 100%; height: 4px; border-radius: 2px; background: rgba(255,255,255,.08); overflow: hidden; display: block; }
.tile .tb i { display: block; height: 100%; }
.tbz { position: relative; width: 100%; height: 8px; display: block; }
.tbz i { position: absolute; top: 0; bottom: 0; }
.tbz b { position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px; background: #fff; opacity: .9; border-radius: 1px; }
.tip0 { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .08em; color: rgba(255,255,255,.5); }
.ph { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.ph .pl { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; letter-spacing: .14em; color: rgba(255,255,255,.75); }
.ph .pv { font-size: 26px; font-weight: 600; }
.pills { display: flex; gap: 4px; padding: 4px; border-radius: 999px; background: rgba(255,255,255,.06); }
.pill { min-height: 40px; padding: 0 14px; border-radius: 999px; border: 1px solid transparent; background: transparent; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .1em; }
.pill.on { border-color: rgba(95,208,255,.6); background: rgba(95,208,255,.16); }
.xb { width: 44px; height: 44px; border-radius: 50%; border: 1px solid rgba(255,255,255,.2); background: rgba(6,9,15,.6); display: flex; align-items: center; justify-content: center; }
.plotw { display: flex; gap: 8px; }
.yax { position: relative; width: 58px; flex: none; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; color: rgba(255,255,255,.55); }
.yax span { position: absolute; right: 0; transform: translateY(-50%); white-space: nowrap; }
.pc { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.cplot { position: relative; touch-action: pan-y; cursor: crosshair; }
.cplot svg { display: block; width: 100%; }
.cplot[data-k="h"] { user-select: none; -webkit-user-select: none; -webkit-user-drag: none; overflow: hidden; border-radius: 6px; }
.band { position: absolute; top: 0; bottom: 0; background: rgba(95,208,255,.2); border-left: 1px solid #5fd0ff; border-right: 1px solid #5fd0ff; pointer-events: none; display: none; }
.zh { position: absolute; left: 8px; bottom: 8px; max-width: calc(100% - 16px); box-sizing: border-box; padding: 4px 10px; border-radius: 999px; background: rgba(8,12,20,.7); border: 1px solid rgba(255,255,255,.14); font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; color: rgba(255,255,255,.7); pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.xl { position: relative; }
.tch { position: absolute; top: 0; padding: 2px 8px; border-radius: 8px; background: #5fd0ff; color: #06090f; font-size: 10.5px; font-weight: 500; white-space: nowrap; display: none; pointer-events: none; }
.hz { display: none; align-items: center; gap: 8px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; color: rgba(255,255,255,.75); letter-spacing: 0; }
.hz .zb { padding: 4px 10px; border-radius: 999px; background: rgba(95,208,255,.14); border: 1px solid rgba(95,208,255,.4); }
.hz .rs { min-height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid rgba(255,138,92,.6); background: rgba(255,138,92,.14); font-size: 10.5px; letter-spacing: .08em; }
.sbw { display: none; flex-direction: column; gap: 3px; margin-left: 60px; }
.sb { position: relative; height: 22px; border-radius: 11px; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.12); overflow: hidden; cursor: ew-resize; touch-action: none; user-select: none; -webkit-user-select: none; }
.sb i { position: absolute; top: 2px; bottom: 2px; min-width: 24px; border-radius: 9px; background: rgba(95,208,255,.45); border: 1px solid #5fd0ff; pointer-events: none; }
.sbh { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; color: rgba(255,255,255,.5); }
.xl { display: flex; justify-content: space-between; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; color: rgba(255,255,255,.55); }
.cur { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(255,255,255,.4); pointer-events: none; display: none; }
.dot { position: absolute; width: 11px; height: 11px; margin: -5.5px 0 0 -5.5px; border-radius: 50%; border: 2px solid #06090f; pointer-events: none; display: none; }
.tip { position: absolute; top: 6px; padding: 8px 12px; border-radius: 12px; border: 1px solid rgba(95,208,255,.4); background: rgba(6,9,15,.95); white-space: nowrap; display: none; flex-direction: column; gap: 4px; pointer-events: none; z-index: 3; }
.tip .tt { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .06em; color: rgba(255,255,255,.7); }
.tip .tr { display: flex; align-items: center; gap: 8px; font-size: 12.5px; }
.tip .tr i { width: 8px; height: 8px; border-radius: 50%; }
.tip .tr b { margin-left: 12px; font-weight: 600; }
.nod { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 12.5px; color: rgba(255,255,255,.5); pointer-events: none; }
.actr { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border-radius: 16px; border: 1px solid rgba(255,255,255,.18); }
.actt { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .14em; flex: 1 1 120px; }
.actb { min-height: 44px; padding: 0 22px; border-radius: 999px; border: 1.5px solid; color: #fff; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 12px; font-weight: 600; letter-spacing: .12em; margin-left: auto; }
.actb:disabled { opacity: .5; }
.enb { display: flex; flex-direction: column; gap: 10px; border-top: 1px solid rgba(255,255,255,.1); padding-top: 12px; }
.enh { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.enl { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .16em; color: rgba(255,255,255,.7); }
.enn { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.enn .xb:disabled { opacity: .3; }
.ent { flex: 1 1 140px; text-align: center; font-size: 15px; font-weight: 600; min-width: 0; }
.dti { min-height: 44px; padding: 0 10px; border-radius: 12px; border: 1px solid rgba(255,255,255,.25); background: rgba(255,255,255,.05); color: #fff; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 12px; color-scheme: dark; }
.entot { display: flex; align-items: baseline; gap: 18px; flex-wrap: wrap; }
.enk { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .12em; min-height: 12px; }
.env { font-size: 28px; font-weight: 700; }
.enbars { display: flex; align-items: stretch; gap: 2px; height: 120px; }
.enc { flex: 1; min-width: 0; display: flex; flex-direction: column; cursor: pointer; }
.en1 { flex: 1 1 0; min-height: 0; display: flex; align-items: flex-end; }
.en2 { flex: 1 1 0; min-height: 0; display: flex; align-items: flex-start; }
.en1 i, .en2 i { display: block; width: 100%; }
.en1 i { border-radius: 3px 3px 0 0; } .en2 i { border-radius: 0 0 3px 3px; }
.enax { display: flex; gap: 2px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; color: rgba(255,255,255,.5); }
.enax span { flex: 1; min-width: 0; text-align: center; white-space: nowrap; overflow: visible; }
.enrd { min-height: 20px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 12px; color: rgba(255,255,255,.8); }
.t3c { position: absolute; transform: translateX(-50%); box-sizing: border-box; padding: 7px 9px 8px; border-radius: 13px; border: 1.5px solid; background: linear-gradient(160deg, rgba(178,140,255,.16), rgba(8,12,20,.97) 65%); display: flex; flex-direction: column; gap: 4px; color: #fff; cursor: pointer; font: inherit; text-align: left; }
.t3c.t3r { transform: translate(-50%, -50%); padding: 6px 10px; border-radius: 12px; gap: 4px; }
.t3h { display: flex; align-items: center; gap: 5px; min-width: 0; }
.t3h b { font-size: 11.5px; font-weight: 600; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.t3h i, .t3b i { font-style: normal; font-size: 9.5px; color: rgba(255,255,255,.6); white-space: nowrap; }
.t3e { flex: none; padding: 0 4px; border-radius: 5px; background: rgba(255,210,74,.2); font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 8.5px; color: #ffd24a; }
.t3w { font-size: 15px; font-weight: 700; white-space: nowrap; }
.t3r .t3w { font-size: 13px; }
.t3b { display: flex; align-items: center; gap: 7px; }
.t3s { display: flex; height: 6px; border-radius: 3px; overflow: hidden; background: rgba(255,255,255,.08); }
.t3v { display: flex; justify-content: space-between; gap: 4px; font-size: 9.5px; }
.t3v.g3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; }
.t3v span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.t3l { position: absolute; transform: translate(-50%, -50%); pointer-events: none; display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; line-height: 1.4; color: rgba(255,255,255,.7); }
.t3l > .mono { font-size: 11px; letter-spacing: .18em; color: #b28cff; }
.t3g { display: flex; gap: 10px; flex-wrap: wrap; }
.t3g span { display: flex; align-items: center; gap: 5px; font-size: 10.5px; }
.t3g i { width: 14px; height: 3px; border-radius: 2px; }
.nr .t3c { padding: 6px 8px 7px; gap: 4px; } .nr .t3c .t3w { font-size: 13.5px; } .nr .t3c .t3h b { font-size: 10.5px; } .nr .t3c .t3v { font-size: 8.5px; letter-spacing: -.02em; }
.nr .t3l { gap: 3px; font-size: 10.5px; line-height: 1.35; } .nr .t3l > .mono { font-size: 9.5px; letter-spacing: .16em; } .nr .t3g { gap: 8px; } .nr .t3g span { font-size: 9px; } .nr .t3g i { width: 10px; }
.t3k { display: flex; gap: 8px; flex-wrap: wrap; }
.t3k span { padding: 6px 12px; border-radius: 999px; border: 1px solid; font-size: 11px; }
.t3ct { font-size: 10.5px; letter-spacing: .14em; color: rgba(255,255,255,.7); }
.t3ms { display: flex; gap: 10px; flex-wrap: wrap; }
.t3m { flex: 1 1 92px; min-width: 0; padding: 8px; border-radius: 14px; border: 1px solid; background: rgba(255,255,255,.02); display: flex; flex-direction: column; gap: 6px; cursor: pointer; font: inherit; color: #fff; text-align: left; }
.t3m > span:first-child { font-size: 10.5px; letter-spacing: .06em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.t3mp { position: relative; display: block; height: 70px; }
.t3mp svg { display: block; width: 100%; height: 70px; }
.t3mx { position: absolute; left: 2px; top: 0; font-size: 9px; color: rgba(255,255,255,.55); }
.t3no { padding: 10px 14px; border-radius: 14px; border: 1px dashed rgba(255,210,74,.5); background: rgba(255,210,74,.06); font-size: 12px; color: rgba(255,255,255,.75); line-height: 1.45; }
.stats em { font-style: normal; font-size: 9px; letter-spacing: .06em; }
.stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.stats div { padding: 8px 10px; border-radius: 12px; background: rgba(255,255,255,.04); display: flex; flex-direction: column; gap: 2px; }
.stats span { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; letter-spacing: .14em; color: rgba(255,255,255,.6); }
.stats b { font-size: 15px; font-weight: 600; }
.thl { display: flex; flex-wrap: wrap; gap: 6px 14px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .06em; color: rgba(255,255,255,.65); }
.thl span { display: flex; align-items: center; gap: 6px; }
.thl i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
.pnl { padding: 14px 16px 12px; border-radius: 18px; border: 1px solid; display: flex; flex-direction: column; gap: 10px; margin-bottom: 10px; }
.pop { position: fixed; inset: 0; z-index: 999; background: rgba(3,6,12,.78); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); display: flex; opacity: 0; visibility: hidden; pointer-events: none; transition: opacity .4s ease, visibility 0s linear .45s; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
.pop.on { opacity: 1; visibility: visible; pointer-events: auto; transition: opacity .5s ease, visibility 0s; }
.pop .sheet { transform: scale(.12); opacity: 0; transition: transform .42s cubic-bezier(.4,0,.6,1), opacity .35s ease; }
.pop.on .sheet { transform: none; opacity: 1; transition: transform .6s cubic-bezier(.2,.9,.25,1.12), opacity .4s ease; }
.sheet { position: relative; width: 100%; max-width: 720px; max-height: 92vh; overflow: auto; border-radius: 26px; border: 1.5px solid rgba(255,138,92,.55); box-shadow: 0 0 60px rgba(255,138,92,.25); background: #080c14; }
.sheet .axp { border: 0; border-radius: 0; background: none; }
.phd { position: sticky; top: 0; z-index: 3; display: flex; justify-content: space-between; align-items: center; padding: 10px 12px 4px 20px; background: linear-gradient(180deg, #080c14 70%, rgba(8,12,20,0)); font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .16em; color: #ff8a5c; }
.root.sm .pop { align-items: flex-end; padding: 0; }
.root.sm .sheet { max-width: 520px; max-height: 94vh; border-radius: 24px 24px 0 0; border-bottom: 0; box-shadow: 0 -10px 50px rgba(255,138,92,.22); }
.two { display: flex; flex-wrap: wrap; gap: 18px; align-items: flex-start; }
.two > .a { flex: 1 1 380px; min-width: 0; }
.two > .b { flex: 2 1 560px; min-width: 0; }
.axp { padding: 18px 20px; border-radius: 22px; border: 1px solid rgba(255,138,92,.35); background: linear-gradient(160deg, rgba(255,138,92,.08), rgba(255,255,255,.015) 55%); display: flex; flex-direction: column; gap: 14px; }
.axh { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.axh .lg { display: flex; align-items: center; gap: 12px; }
.axh .lg > span:first-child { width: 40px; height: 40px; flex: none; border-radius: 12px; border: 1px solid rgba(255,138,92,.55); background: rgba(255,138,92,.12); display: flex; align-items: center; justify-content: center; }
.axh b { display: block; font-size: 17px; font-weight: 600; }
.axh i { display: block; font-style: normal; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .16em; color: #ff8a5c; }
.lab { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .14em; color: rgba(255,255,255,.66); }
.fld { position: relative; display: flex; flex-direction: column; gap: 5px; padding: 10px 14px; border-radius: 14px; border: 1px solid rgba(255,255,255,.09); background: rgba(255,255,255,.035); }
.fld select { min-height: 34px; border: none; outline: none; background: transparent; color: #fff; font: inherit; font-size: 15px; font-weight: 500; color-scheme: dark; }
.fld select option { color: #fff; background: #1c1c1c; }
.fld .ov { position: absolute; inset: 0; border: none; border-radius: 14px; background: transparent; z-index: 2; }
.fld .lk { position: absolute; top: 10px; right: 14px; z-index: 3; pointer-events: none; }
.seg { display: grid; gap: 4px; padding: 4px; border-radius: 14px; background: rgba(255,255,255,.05); }
.seg button { min-width: 0; overflow-wrap: anywhere; min-height: 44px; padding: 4px 6px; border-radius: 10px; border: 1px solid transparent; background: transparent; font-size: 12px; line-height: 1.25; color: rgba(255,255,255,.7); }
.seg button.on { border-color: rgba(255,138,92,.7); background: rgba(255,138,92,.18); color: #fff; }
.stp { padding: 10px 12px; border-radius: 14px; border: 1px solid rgba(255,255,255,.09); background: rgba(255,255,255,.035); display: flex; flex-direction: column; gap: 8px; }
.stp div { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.stp button { width: 44px; height: 44px; border-radius: 50%; border: 1px solid rgba(255,255,255,.25); background: rgba(6,9,15,.6); font-size: 20px; }
.stp b { font-size: 22px; font-weight: 600; color: #ff8a5c; }
.ctl { display: flex; flex-direction: column; gap: 8px; }
.sw { display: flex; align-items: center; gap: 14px; padding: 12px 16px; min-height: 64px; border-radius: 16px; border: 1px solid; text-align: left; width: 100%; }
.sw .ib { width: 40px; height: 40px; flex: none; border-radius: 12px; border: 1px solid; background: rgba(255,255,255,.04); display: flex; align-items: center; justify-content: center; }
.sw .sn { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.sw .sn b { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
.sw .sn i { font-style: normal; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; letter-spacing: .1em; }
.tg { width: 46px; height: 26px; flex: none; border-radius: 13px; position: relative; }
.tg::after { content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: left .15s; }
.tg.on::after { left: 23px; }
.rd { border-radius: 16px; border: 1px solid rgba(255,255,255,.09); background: rgba(255,255,255,.03); }
.rd > button { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 16px; min-height: 52px; border: none; background: transparent; text-align: left; font-size: 15px; font-weight: 600; }
.rd .gr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; padding: 0 12px 12px; }
.rd .gr div { padding: 9px 12px; border-radius: 12px; background: rgba(255,255,255,.04); display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.rd .gr span { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9.5px; letter-spacing: .12em; color: rgba(255,255,255,.62); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rd .gr b { font-size: 15px; font-weight: 600; }
.lkr { display: flex; align-items: center; gap: 8px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .12em; color: rgba(255,255,255,.6); }
.unl { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 6px 6px 14px; border-radius: 999px; border: 1px solid rgba(46,232,122,.45); background: rgba(46,232,122,.08); font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; letter-spacing: .12em; color: #2ee87a; }
.unl button { min-height: 40px; padding: 0 16px; border-radius: 999px; border: 1px solid rgba(46,232,122,.5); background: transparent; font-family: inherit; font-size: 10.5px; letter-spacing: .12em; color: #2ee87a; }
.kp { padding: 14px 16px 16px; border-radius: 18px; border: 1px solid rgba(255,138,92,.55); background: linear-gradient(180deg, rgba(255,138,92,.12), rgba(8,12,20,.7)); box-shadow: 0 0 30px rgba(255,138,92,.18); display: flex; flex-direction: column; align-items: center; gap: 12px; }
.kp .kt { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; letter-spacing: .16em; color: #ff8a5c; text-align: center; }
.kp .kd { display: flex; gap: 14px; height: 18px; align-items: center; }
.kp .kd i { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid rgba(255,255,255,.55); }
.kp .ke { min-height: 16px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; letter-spacing: .1em; color: #ff5a5a; }
.kp .kg { display: grid; grid-template-columns: repeat(3, 64px); gap: 8px; }
.kp .kg button { width: 64px; height: 52px; border-radius: 14px; border: 1px solid rgba(255,255,255,.18); background: rgba(6,9,15,.6); font-size: 20px; font-weight: 500; }
.empty { display: flex; align-items: center; justify-content: center; padding: 40px 22px; border-radius: 18px; border: 1px dashed rgba(255,255,255,.22); color: rgba(255,255,255,.6); font-size: 14px; text-align: center; }
.leg { display: flex; flex-wrap: wrap; gap: 8px 18px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10.5px; letter-spacing: .06em; color: rgba(255,255,255,.75); }
.leg span { display: flex; align-items: center; gap: 8px; }
.leg i { width: 16px; height: 3px; border-radius: 2px; display: inline-block; }
.leg.lgv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; padding-top: 8px; border-top: 1px solid rgba(255,255,255,.1); font-family: inherit; font-size: 12.5px; letter-spacing: 0; color: rgba(255,255,255,.7); }
.leg.lgv span { gap: 7px; min-width: 0; }
.leg.lgv i { width: 9px; height: 9px; border-radius: 50%; flex: none; }
.leg.lgv b { margin-left: auto; font-weight: 600; color: #fff; white-space: nowrap; }
.hh { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: .2em; color: #5fd0ff; }
.root.sm { padding: 16px 12px 24px; }
.root.sm .h1 { font-size: 24px; }
.root.sm .seg { grid-template-columns: minmax(0, 1fr) !important; }
.root.sm .box { padding: 14px 12px; }
.root.sm .cols { font-size: 9.5px; letter-spacing: .12em; }
.cs { max-width: 640px; border-color: rgba(255,255,255,.25); }
.cs .pnl { border: 0 !important; background: none !important; box-shadow: none !important; margin: 0; padding: 18px 20px 20px; }
.bil { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 10px; letter-spacing: .1em; }
.sbg { position: absolute; transform: translate(-50%, -50%); border-radius: 50%; border: 1.5px solid #b28cff; background: #0b1020; box-shadow: 0 0 10px rgba(178,140,255,.55); display: flex; align-items: center; justify-content: center; padding: 0; z-index: 3; cursor: pointer; }
.tdot { position: absolute; transform: translate(-50%, -50%); border-radius: 50%; border: 1.5px solid; background: rgba(8,12,20,.97); display: flex; align-items: center; justify-content: center; padding: 0; z-index: 3; cursor: pointer; }
.tdot i { display: block; width: 38%; height: 38%; border-radius: 50%; }
.tdot::after { content: ''; position: absolute; inset: -10px; border-radius: 50%; }
.tdot:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.sbg:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.sbr { position: relative; overflow: hidden; display: flex; align-items: center; gap: 12px; text-align: left; width: 100%; padding: 12px 14px; min-height: 56px; border-radius: 14px; border: 1px solid rgba(255,255,255,.1); background: rgba(255,255,255,.03); color: #fff; cursor: pointer; font: inherit; }
.sqr { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1; box-sizing: border-box; border: 1.5px solid; background: linear-gradient(160deg, rgba(178,140,255,.14), rgba(8,12,20,.97) 65%); display: flex; flex-direction: column; align-items: center; justify-content: flex-start; gap: 2px; padding: 6px 0 5px; border-radius: 16px; color: #fff; cursor: pointer; }
.sqr .q1 { white-space: nowrap; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 9px; font-weight: 500; letter-spacing: .04em; line-height: 1; color: #2ee87a; }
.sqr .q2 { font-size: 14.5px; font-weight: 600; line-height: 1; }
.sqr .q3 { max-width: 92%; font-size: 9.5px; line-height: 1.1; color: rgba(255,255,255,.78); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sqr .q4 { margin-top: auto; padding-bottom: 2px; font-size: 13px; font-weight: 600; line-height: 1; }
.sqr .qb { position: absolute; left: 0; bottom: 0; height: 3px; background: #b28cff; box-shadow: 0 0 10px #b28cff; }
.sqr.cp { padding: 4px 0 3px; border-radius: 13px; gap: 1px; } .sqr.cp .q2 { font-size: 12px; } .sqr.cp .q3 { font-size: 8.5px; } .sqr.cp .q4 { font-size: 11px; }
.lrw { position: absolute; transform: translateY(-50%); box-sizing: border-box; border-radius: 10px; border: 1.2px solid; display: flex; align-items: center; gap: 6px; padding: 0 8px; overflow: visible; cursor: pointer; font: inherit; color: #fff; text-align: left; }
.lrw svg { flex: none; } .lrw .n { flex: 1; min-width: 0; font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .lrw .w { font-size: 10.5px; font-weight: 600; white-space: nowrap; }
.lrw .lb { position: absolute; left: 0; bottom: 0; height: 2px; border-radius: 0 0 0 10px; }
.lrw.un { cursor: default; border-style: dashed; background: rgba(255,111,181,.08); } .lrw.un .n, .lrw.un .w { color: #ff6fb5; }
.nr .sqr { padding: 5px 0; border-radius: 14px; } .nr .sqr .q2 { font-size: 12.5px; } .nr .sqr .q3 { font-size: 8.5px; } .nr .sqr .q4 { font-size: 11.5px; }
.ivb { position: absolute; transform: translate(-50%, -50%); box-sizing: border-box; border: 1.5px solid #ff8a5c; background: linear-gradient(160deg, rgba(255,138,92,.16), rgba(8,12,20,.97) 60%); box-shadow: 0 0 30px rgba(255,138,92,.3); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; text-align: center; }
`;

class FvHudCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._sel = null; this._met = 'w'; this._bpOpen = false; this._axi = null; this._prng = '24h'; this._hrng = null; this._cache = {}; this._loading = {}; this._cm = {}; this._sigs = {}; this._hz = null; this._hp = {}; this._hpz = null; this._hsel = null; this._hsb = null; this._hov = false; this._hfull = null;
    this._lock = { left: 0, ask: false, pin: '', err: false, want: null }; this._rdOpen = true; this._narrow = false; this._ep = 'd'; this._ed = null; this._eh = null; this._ec = {}; this._el = {};
    const r = this.shadowRoot;
    r.addEventListener('click', (e) => this._click(e));
    r.addEventListener('change', (e) => this._change(e));
    r.addEventListener('pointermove', (e) => this._pmove(e));
    r.addEventListener('pointerdown', (e) => { this._pmove(e); this._pdown(e); });
    r.addEventListener('pointerup', (e) => this._pup(e));
    r.addEventListener('pointercancel', (e) => this._pup(e, true));
    r.addEventListener('pointerleave', (e) => this._pleave(e), true);
    r.addEventListener('wheel', (e) => this._pwheel(e), { passive: false });
    r.addEventListener('dblclick', (e) => this._pdbl(e));
  }

  static getConfigElement() { return document.createElement('fv-hud-card-editor'); }
  static getStubConfig() {
    return {
      title: 'Fotovoltaico', subtitle: 'ENERGIA',
      mode: 'single', inverters: [], solar: { name: 'Solare', entity: '', sub: 'PV1 + PV2', voltage_entity: '', current_entity: '', mppt2: { name: 'MPPT 2', entity: '', voltage_entity: '', current_entity: '' }, mppt3: { name: 'MPPT 3', entity: '', voltage_entity: '', current_entity: '' }, mppt4: { name: 'MPPT 4', entity: '', voltage_entity: '', current_entity: '' } }, grid: { name: 'Rete Enel', entity: '', voltage_entity: '' },
      battery: { name: 'Batteria', entity: '', soc_entity: '', charging_positive: true, capacity_kwh: '', min_soc: 20 }, battery2: { name: 'Batteria 2', entity: '', soc_entity: '', charging_positive: true }, home: { name: 'Casa', entity: '' },
      loads: [], indicators: [], axpert: { title: 'Inverter', controls: [], switches: [], readings: [], lock: { enabled: false, pin: '', seconds: 30, protect_controls: true, protect_switches: true } },
      history: { title: 'STORICO POTENZE', series: [], ranges: ['24h', '7g', '30g'], height: 260 },
    };
  }
  getCardSize() { return 16; }
  getGridOptions() { return { columns: 12, min_columns: 6, rows: 'auto' }; }

  setConfig(config) {
    if (!config) throw new Error(fvTr(fvUiLang(null, null), 'Configurazione mancante'));
    const c = fvCleanLists(JSON.parse(JSON.stringify(config))); const d = FvHudCard.getStubConfig();
    ['solar', 'grid', 'battery', 'battery2', 'home'].forEach((k) => { c[k] = Object.assign({}, d[k], c[k] || {}); });
    c.loads = Array.isArray(c.loads) ? c.loads.slice(0, FV_MAX_LOADS) : [];
    c.mode = c.mode === 'multi' || c.mode === 'tri' ? c.mode : 'single';
    c.tri = Object.assign({}, c.tri && typeof c.tri === 'object' ? c.tri : {}); c.tri.output = Object.assign({}, c.tri.output || {}); c.tri.zones = (Array.isArray(c.tri.zones) ? c.tri.zones : []).slice(0, 3).map((z) => Object.assign({}, z && typeof z === 'object' ? z : {}, { loads: (z && Array.isArray(z.loads) ? z.loads : []).slice(0, FV_MAX_ZONE) }));
    c.solar.mppt2 = Object.assign({}, d.solar.mppt2, c.solar.mppt2 || {}); c.solar.mppt3 = Object.assign({}, d.solar.mppt3, c.solar.mppt3 || {}); c.solar.mppt4 = Object.assign({}, d.solar.mppt4, c.solar.mppt4 || {});
    c.inverters = (Array.isArray(c.inverters) ? c.inverters : []).slice(0, FV_MAX_INV).map((v) => { v = v && typeof v === 'object' ? v : {}; ['phase', 'battery', 'home'].forEach((k) => { if (!v[k] || typeof v[k] !== 'object') v[k] = {}; }); if (!Array.isArray(v.mppt)) v.mppt = []; v.loads = Array.isArray(v.loads) ? v.loads.slice(0, FV_MAX_LOADS_INV) : []; v.axpert = Object.assign({ controls: [], switches: [], readings: [] }, v.axpert && typeof v.axpert === 'object' ? v.axpert : {}); ['controls', 'switches', 'readings'].forEach((k) => { if (!Array.isArray(v.axpert[k])) v.axpert[k] = []; }); return v; });
    c.inverters.forEach((v) => { if (!v.output || typeof v.output !== 'object') v.output = {}; if (v.ups && typeof v.ups === 'object') v.ups.loads = (Array.isArray(v.ups.loads) ? v.ups.loads : []).slice(0, FV_MAX_UPS_INV); });
    if (c.ups && typeof c.ups === 'object') c.ups.loads = (Array.isArray(c.ups.loads) ? c.ups.loads : []).slice(0, FV_MAX_UPS);
    c.three_phase = Object.assign({}, c.three_phase && typeof c.three_phase === 'object' ? c.three_phase : {}); c.three_phase.loads = (Array.isArray(c.three_phase.loads) ? c.three_phase.loads : []).filter((x) => x && typeof x === 'object').slice(0, FV_MAX_T3);
    c.indicators = Array.isArray(c.indicators) ? c.indicators.slice(0, FV_MAX_IND) : [];
    c.axpert = Object.assign({}, d.axpert, c.axpert || {}); c.axpert.lock = Object.assign({}, d.axpert.lock, c.axpert.lock || {});
    ['controls', 'switches', 'readings'].forEach((k) => { if (!Array.isArray(c.axpert[k])) c.axpert[k] = []; });
    c.history = Object.assign({}, d.history, c.history || {});
    c.economy = Object.assign({}, c.economy || {}); c.economy.export = Object.assign({}, c.economy.export || {}); c.economy.bill = Object.assign({}, c.economy.bill || {});
    ['history', 'rules'].forEach((k) => { if (!Array.isArray(c.economy.bill[k])) c.economy.bill[k] = []; });
    if (!Array.isArray(c.history.series)) c.history.series = [];
    /* solo intervalli conosciuti (24h, 7g, 30g), senza doppioni: uno sconosciuto (es. «1h») mandava in errore la card */
    c.history.ranges = (Array.isArray(c.history.ranges) ? c.history.ranges : []).map(String).filter((r, i, a) => FV_RANGES[r] && a.indexOf(r) === i);
    if (!c.history.ranges.length) c.history.ranges = ['24h', '7g', '30g'];
    this._cfg0 = c; this._applyLang();
  }
  /* lingua dell'interfaccia: quella scelta nell'editor oppure quella di Home Assistant; i testi di default della configurazione si traducono con essa */
  _ul() { return fvUiLang(this._cfg0 ? this._cfg0.language : null, this._hass); }
  _t(s, ...a) { return fvTr(this._lc || this._ul(), s, a); }
  _applyLang() {
    const l = this._ul(); this._lc = l; const c = JSON.parse(JSON.stringify(this._cfg0));
    const lz = (o, k) => { if (o && typeof o[k] === 'string') o[k] = fvTr(l, o[k]); };
    lz(c, 'title'); lz(c, 'subtitle'); lz(c.solar, 'name'); lz(c.grid, 'name'); lz(c.battery, 'name'); lz(c.battery2, 'name'); lz(c.home, 'name'); lz(c.axpert, 'title'); lz(c.history, 'title');
    this._config = c; this._hz = null; this._ents = null; this._cache = {}; this._sigs = {}; this._bl = null; this._ecv = null; this._ec = {}; this._arTs = 0; this._est = null; this._sel = null; this._met = 'w'; this._bpOpen = false; this._axi = null; this._hrng = c.history.ranges[0];
    this._build(); this._update(true);
  }
  set hass(h) { this._hass = h; if (this._config) { if (this._cfg0 && this._ul() !== this._lc) this._applyLang(); else this._update(false); } }

  connectedCallback() {
    if (!this._ro) this._ro = new ResizeObserver(() => this._measure());
    this._ro.observe(this);
    clearInterval(this._utm); this._utm = setInterval(() => this._tickUpd(), 1000); clearInterval(this._rtm); this._rtm = setInterval(() => { this._rot = (this._rot || 0) + 1; if (!this.shadowRoot) return; this.shadowRoot.querySelectorAll('[data-soc]').forEach((el) => { const t = this._socTxt(el.dataset.soc.split('|'), !!el.dataset.short); if (t) el.textContent = t; }); }, 5000);
    this._timer = setInterval(() => { if (!this.isConnected || !this._hass) return; this._enLoad(true); Object.keys(this._cache).forEach((k) => { const [id, rg] = k.split('|'); this._fetch(id, rg).then((r) => { this._cache[k] = r; this._paint('p'); this._paint('h'); }).catch(() => {}); }); }, 300000);
    this._measure();
  }
  disconnectedCallback() { if (this._ro) this._ro.disconnect(); clearInterval(this._timer); clearInterval(this._iv); clearInterval(this._rtm); clearInterval(this._utm); }

  _measure() {
    const w = this.clientWidth; if (!w || !this._config) return;
    const narrow = w < 980; const root = this.shadowRoot.querySelector('.root');
    if (root) root.classList.toggle('sm', w < 560);
    if (narrow !== this._narrow) { this._narrow = narrow; this._sigs.flow = null; this._update(false); }
  }

  /* ---------- dati ---------- */
  _flowIds() {
    const c = this._config; const a = [c.solar.entity, c.solar.mppt2.entity, c.solar.mppt3.entity, c.solar.mppt4.entity, c.grid.entity, c.grid.voltage_entity, c.grid.frequency_entity, c.battery.entity, c.battery.soc_entity, c.battery2.entity, c.battery2.soc_entity, c.home.entity];
    c.loads.forEach((l) => { a.push(l.entity, l.sub_entity, l.soc_entity, l.soc2_entity, l.soc3_entity, l.action_entity); (l.sub_loads || []).forEach((x) => x && a.push(x.entity, x.action_entity)); });
    const t3 = c.three_phase || {}; const t3e = (o) => [o.entity, o.l1_entity, o.l2_entity, o.l3_entity]; a.push(...t3e(t3)); (t3.loads || []).forEach((l) => a.push(...t3e(l)));
    const tr = c.tri || {}; if (c.mode === 'tri') { a.push(c.grid.l1_entity, c.grid.l2_entity, c.grid.l3_entity); const op = tr.output || {}; a.push(op.entity, op.l1_entity, op.l2_entity, op.l3_entity); (tr.zones || []).forEach((z) => { if (!z) return; a.push(z.entity); (z.loads || []).forEach((l) => { if (!l) return; a.push(l.entity, l.soc_entity, l.soc2_entity, l.soc3_entity, l.action_entity); (l.sub_loads || []).forEach((x) => x && a.push(x.entity, x.action_entity)); }); }); }
    const upE = (u) => { if (u && u.enabled) { a.push(u.entity); (u.loads || []).forEach((l) => { if (!l) return; a.push(l.entity, l.soc_entity, l.action_entity); (l.sub_loads || []).forEach((x) => x && a.push(x.entity, x.action_entity)); }); } }; upE(c.ups);
    c.inverters.forEach((v) => { upE(v.ups); a.push(v.phase.entity, v.phase.voltage_entity, v.battery.entity, v.battery.soc_entity, v.home.entity, v.output && v.output.entity); (v.mppt || []).forEach((m) => m && a.push(m.entity)); v.loads.forEach((l) => { a.push(l.entity, l.soc_entity, l.soc2_entity, l.soc3_entity, l.action_entity); (l.sub_loads || []).forEach((x) => x && a.push(x.entity, x.action_entity)); }); });
    return a;
  }
  _entIds() {
    if (this._ents) return this._ents; const c = this._config; const s = new Set();
    this._flowIds().forEach((x) => x && s.add(x));
    c.indicators.forEach((i) => i.entity && s.add(i.entity));
    ['controls', 'switches', 'readings'].forEach((k) => c.axpert[k].forEach((i) => i.entity && s.add(i.entity)));
    c.inverters.forEach((v) => ['controls', 'switches', 'readings'].forEach((k) => v.axpert[k].forEach((i) => i && i.entity && s.add(i.entity))));
    c.history.series.forEach((i) => i.entity && s.add(i.entity));
    return (this._ents = Array.from(s));
  }
  _st(id) { return id && this._hass ? this._hass.states[id] : undefined; }
  _raw(id) { const st = this._st(id); if (!st) return null; const v = parseFloat(st.state); return isNaN(v) ? null : v; }
  _unit(id) { const st = this._st(id); return (st && st.attributes && st.attributes.unit_of_measurement) || ''; }
  _pw(id) { const v = this._raw(id); if (v == null) return null; const u = this._unit(id); return u === 'kW' ? v * 1000 : u === 'MW' ? v * 1e6 : v; }
  _lang() { const l = this._cfg0 && this._cfg0.language; if (l && l !== 'auto') return l; return (this._hass && this._hass.locale && this._hass.locale.language) || this._lc || 'it'; }
  _f(v, dec) {
    if (v == null || isNaN(v)) return '—';
    const o = dec != null && dec !== '' ? { minimumFractionDigits: +dec, maximumFractionDigits: +dec } : { minimumFractionDigits: 0, maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 1 : 2 };
    return Number(v).toLocaleString(this._lang(), o);
  }
  _fw(w) { if (w == null) return '—'; return Math.abs(w) >= 1000 ? (w / 1000).toLocaleString(this._lang(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kW' : Math.round(w).toLocaleString(this._lang()) + ' W'; }
  _name(it, fb) { if (it && it.name) return it.name; const st = this._st(it && it.entity); return (st && st.attributes.friendly_name) || fb || (it && it.entity) || this._t('Elemento'); }
  _dead(id) { const st = this._st(id); return !st || st.state === 'unavailable' || st.state === 'unknown'; }

  _flowData() {
    const c = this._config; const n = (v) => (v == null ? 0 : v);
    const sm = this._smp(); const dual = sm.length > 1; const ms = sm.map((x) => Math.max(0, n(this._pw(x.cfg.entity)))); const m1 = ms[0] || 0; const m2 = ms[1] || 0; const pv = ms.reduce((a, x) => a + x, 0);
    let g = n(this._pw(c.grid.entity)); if (c.grid.import_positive === false) g = -g; const grid = Math.max(0, g);
    const bats = [c.battery].concat(this._bat2On() ? [c.battery2] : []).map((bc) => { let bw = n(this._pw(bc.entity)); if (bc.charging_positive === false) bw = -bw; return { b: bw, soc: this._raw(bc.soc_entity) }; });
    const b = bats.reduce((a, x) => a + x.b, 0); const socs = bats.map((x) => x.soc).filter((x) => x != null);
    const soc = socs.length ? socs.reduce((a, x) => a + x, 0) / socs.length : null;
    const ch = Math.max(0, b); const dis = Math.max(0, -b);
    const sb = Math.min(pv, ch); const rb = Math.max(0, ch - sb);
    const f = { sc: pv - sb, sb, rb, rc: Math.max(0, grid - rb), bc: dis };
    /* uscita dell'inverter = solare + rete (con segno: l'immissione è negativa) − batteria (con segno: la carica è positiva) */
    const calc = Math.max(0, pv + g - b); const hw = c.home.entity ? this._pw(c.home.entity) : null;
    const loads = c.loads.map((l) => ({ w: Math.max(0, n(this._pw(l.entity))) }));
    /* uscita UPS: l'inverter esce con casa (LOAD) + UPS; senza sensore casa la casa è l'uscita meno l'UPS */
    const U = this._upsOf(c); const uls = U ? U.loads.map((l) => ({ w: Math.max(0, n(this._pw(l.entity))) })) : []; const usum = uls.reduce((a, x) => a + x.w, 0);
    const us = U && U.entity ? this._pw(U.entity) : null; const upw = U ? (us != null ? Math.max(0, us) : usum) : 0;
    const home = hw != null ? hw : Math.max(0, calc - upw);
    return { pv, m1, m2, ms, dual, g, grid, b, bats, soc, f, home, out: hw != null ? hw + upw : calc, uon: !!U, upw, uls, uun: Math.max(0, upw - usum), loads, volt: this._raw(c.grid.voltage_entity), vu: this._unit(c.grid.voltage_entity) || 'V' };
  }

  /* ---------- struttura ---------- */
  _build() {
    const c = this._config;
    this.shadowRoot.innerHTML = `<style>${FV_CSS}</style><div class="root"><div class="in">
      <div class="head"><div><div class="kick">${fvEsc(c.subtitle || this._t('ENERGIA'))}</div><div class="h1">${fvEsc(c.title || this._t('Fotovoltaico'))}</div></div><div class="chips" id="chips"></div></div>
      <div class="box"><div class="cols"><span>${this._t('CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE')}</span><span class="lc">${this._t('QUOTA SUL CONSUMO')}</span></div><div id="flow"></div></div>
      <div id="panel"></div><div id="tiles"></div>
      <div class="two"><div class="b" id="hist" style="flex:1 1 100%"></div></div>
    </div>
    <div class="pop" id="pop"><div class="sheet"><div class="phd"><span>${this._t('IMPOSTAZIONI INVERTER')}</span><button type="button" class="xb" data-act="popclose" aria-label="${this._t('Chiudi')}">${fvIcon('x', '#fff', 16, 2)}</button></div><div id="axp"></div></div></div>
    <div class="pop" id="cpop"><div class="sheet cs"><div id="cpanel"></div></div></div>
    <div class="pop" id="tdpop" style="padding:28px"><div class="sheet cs" style="max-width:660px;border:0;box-shadow:0 20px 60px rgba(0,0,0,.6)"><div id="tdbody"></div></div></div>
    <div class="pop" id="bpop"><div class="sheet cs" style="max-width:520px"><div id="bpbody"></div></div></div>
    <div class="pop" id="blpop"><div class="sheet cs" style="max-width:720px;border-color:rgba(110,231,183,.5);box-shadow:0 0 60px rgba(110,231,183,.18)"><div id="blbody"></div></div></div>
    <div class="pop" id="spop"><div class="sheet cs" style="max-width:560px"><div id="spbody"></div></div></div></div>`;
    this._measure();
    const root = this.shadowRoot.querySelector('.root'); if (root) root.classList.toggle('sm', this.clientWidth > 0 && this.clientWidth < 560);
  }
  _$(id) { return this.shadowRoot.getElementById(id); }
  _reg(name, sig, fn) { if (this._sigs[name] === sig) return; this._sigs[name] = sig; fn(); }

  _update(force) {
    if (!this._config || !this.shadowRoot.querySelector('.root')) return;
    const h = this._hass; const ids = this._entIds();
    const S = (list) => list.map((id) => { const st = id && h ? h.states[id] : null; return id + '|' + (st ? st.state : '-'); }).join('§');
    const c = this._config;
    if (force) this._sigs = {};
    this._reg('flow', S(this._flowIds()) + '#' + this._narrow + c.mode + (h ? '1' : '0') + '#' + this._econSig(), () => { this._renderFlow(); });
    this._reg('tiles', S(c.indicators.map((i) => i.entity)) + '#' + JSON.stringify(this._sel) + (h ? '1' : '0'), () => { this._renderTiles(); });
    this._patchPanel();
    if (this._subOpen) this._renderSubPop();
    const axx = this._ax(); const axIds = axx.controls.concat(axx.switches).map((i) => i.entity);
    const L = this._lock; this._reg('axp', S(axIds) + '#' + (L.left > 0) + L.ask + L.pin + L.err + L.want + this._rdOpen + this._axi + (h ? '1' : '0'), () => { this._renderAxp(); });
    this._patchReadings();
    this._reg('hist', this._hrng + '#' + (h ? '1' : '0'), () => { this._renderHist(); });
    this._patchLegend();
    if (h && ids.length) this._loadAll();
    this._econ();
  }

  /* ---------- flusso ---------- */
  /* Sostituisce il disegno del flusso senza far ripartire le animazioni: prima legge a che punto del ciclo
     è ogni linea animata, poi, dopo aver ricostruito il DOM, rimette ogni linea nello stesso punto del ciclo
     (anche se nel frattempo è cambiata la velocità). Senza questo, ogni aggiornamento di un sensore faceva "scattare" le linee. */
  _setFlow(html) {
    const el = this._$('flow'); if (!el) return; const keep = {}; const cnt = {};
    const key = (p) => { const k = p.getAttribute('d') + '|' + p.getAttribute('stroke'); cnt[k] = (cnt[k] || 0) + 1; return k + '#' + cnt[k]; };
    const durOf = (p) => (parseFloat(p.style.animationDuration) || 1) * 1000;
    try {
      el.querySelectorAll('path.fl').forEach((p) => { const a = p.getAnimations && p.getAnimations()[0]; if (a && a.currentTime != null) { const d = durOf(p); keep[key(p)] = ((a.currentTime % d) + d) % d / d; } });
    } catch (e) { /* senza Web Animations si riparte da zero come prima */ }
    el.innerHTML = html;
    try {
      Object.keys(cnt).forEach((k) => { cnt[k] = 0; });
      el.querySelectorAll('path.fl').forEach((p) => { const f = keep[key(p)]; if (f == null) return; const a = p.getAnimations && p.getAnimations()[0]; if (a) a.currentTime = f * durOf(p); });
    } catch (e) { /* idem */ }
  }
  _edge(d, w, col, o) {
    const sw = (o && o.sw) || 2; const dw = (o && o.dw) || 4; const on = w > 5; const dur = (on ? Math.max(.45, 2.4 - Math.log10(w) * .5) : 1).toFixed(2);
    return `<path d="${d}" fill="none" stroke="${col}" stroke-opacity="${on ? .3 : .1}" stroke-width="${sw}"/><path class="${on ? 'fl' : ''}" d="${d}" fill="none" stroke="${col}" stroke-opacity="${on ? 1 : 0}" stroke-width="${dw}" style="animation-duration:${dur}s"/>`;
  }
  _S(a, b) { const m = (a[0] + b[0]) / 2; return `M${a[0]} ${a[1]}C${m} ${a[1]} ${m} ${b[1]} ${b[0]} ${b[1]}`; }
  /* linee come oggetti (d, potenza, colore, opzioni): servono per calcolare i salti prima di disegnarle */
  _eo(d, w, col, o) { return { d, w, col, o }; }
  _edges(E, hr) { return this._hops(E, hr).map((e) => (typeof e === 'string' ? e : this._edge(e.d, e.w, e.col, e.o))).join(''); }
  /* salti a semicerchio: dove una linea verticale incrocia una linea di un altro collegamento (orizzontale o curva) che non è collegata, la verticale la scavalca, come negli schemi elettrici */
  _hops(E, R) {
    R = R || 8;
    const parse = (d) => {
      if (typeof d !== 'string' || !/^[MLC0-9.\s-]+$/.test(d)) return null; const t = d.match(/[MLC]|-?\d+(?:\.\d+)?/g) || []; const out = []; let cur = null; let i = 0;
      while (i < t.length) {
        const k = t[i++];
        if (k === 'M') { cur = [+t[i], +t[i + 1]]; i += 2; }
        else if (k === 'L') { const b = [+t[i], +t[i + 1]]; i += 2; out.push({ k, a: cur, b }); cur = b; }
        else if (k === 'C') { const q = [[+t[i], +t[i + 1]], [+t[i + 2], +t[i + 3]], [+t[i + 4], +t[i + 5]]]; i += 6; out.push({ k, a: cur, c1: q[0], c2: q[1], b: q[2] }); cur = q[2]; }
        else return null;
        if (!cur || cur.some((v) => isNaN(v))) return null;
      }
      return out;
    };
    const S = E.map((e) => (typeof e === 'string' ? null : parse(e.d)));
    const cx = [];
    S.forEach((sg, j) => (sg || []).forEach((s) => {
      if (s.k === 'L' && s.a[1] === s.b[1] && s.a[0] !== s.b[0]) cx.push({ j, x0: Math.min(s.a[0], s.b[0]), x1: Math.max(s.a[0], s.b[0]), y: () => s.a[1] });
      else if (s.k === 'C' && s.a[0] !== s.b[0]) {
        const bx = (t) => (1 - t) ** 3 * s.a[0] + 3 * (1 - t) ** 2 * t * s.c1[0] + 3 * (1 - t) * t * t * s.c2[0] + t ** 3 * s.b[0];
        const by = (t) => (1 - t) ** 3 * s.a[1] + 3 * (1 - t) ** 2 * t * s.c1[1] + 3 * (1 - t) * t * t * s.c2[1] + t ** 3 * s.b[1];
        const up = s.b[0] > s.a[0];
        cx.push({ j, x0: Math.min(s.a[0], s.b[0]), x1: Math.max(s.a[0], s.b[0]), y: (x) => { let lo = 0; let hi = 1; for (let q = 0; q < 40; q++) { const m = (lo + hi) / 2; if ((bx(m) < x) === up) lo = m; else hi = m; } return by((lo + hi) / 2); } });
      }
    }));
    return E.map((e, i) => {
      const sg = S[i]; if (!sg || !sg.length) return e; let ch = false; const f = (v) => +(+v).toFixed(1);
      let d = 'M' + sg[0].a[0] + ' ' + sg[0].a[1];
      sg.forEach((s) => {
        if (s.k === 'L' && s.a[0] === s.b[0] && s.a[1] !== s.b[1]) {
          const x = s.a[0]; const dn = s.b[1] > s.a[1]; const lo = Math.min(s.a[1], s.b[1]); const hi = Math.max(s.a[1], s.b[1]);
          const ys = cx.filter((c) => c.j !== i && E[c.j].col !== e.col && c.x0 < x - 1 && c.x1 > x + 1).map((c) => c.y(x)).filter((y) => y > lo + R + 1 && y < hi - R - 1)
            .sort((a, b) => (dn ? a - b : b - a)).filter((y, k, a) => k === 0 || Math.abs(y - a[k - 1]) > 2 * R + 2);
          ys.forEach((y) => { ch = true; d += 'L' + x + ' ' + f(dn ? y - R : y + R) + 'A' + R + ' ' + R + ' 0 0 ' + (dn ? 1 : 0) + ' ' + x + ' ' + f(dn ? y + R : y - R); });
          d += 'L' + s.b[0] + ' ' + s.b[1];
        } else if (s.k === 'L') d += 'L' + s.b[0] + ' ' + s.b[1];
        else d += 'C' + s.c1[0] + ' ' + s.c1[1] + ' ' + s.c2[0] + ' ' + s.c2[1] + ' ' + s.b[0] + ' ' + s.b[1];
      });
      return ch ? Object.assign({}, e, { d }) : e;
    });
  }
  /* fasce di rendimento MPPT: quelle dell'editor oppure quelle predefinite (4 fasce); null se il bordo a fasce è spento */
  _mbands() {
    const m = this._config.mppt_bands || {}; if (m.enabled === false) return null;
    let rows = (Array.isArray(m.bands) ? m.bands : []).filter((x) => x && isFinite(parseFloat(x.to))).map((x) => ({ to: fvClamp(parseFloat(String(x.to).replace(',', '.')), 0, 100), color: fvHex(x.color, '#ffb43a'), name: x.name || '' }));
    const dflt = !rows.length; if (dflt) rows = fvMbPreset(m.preset || 4);
    rows.sort((a, b) => a.to - b.to); rows[rows.length - 1].to = 100; let a = 0;
    return rows.map((x) => { const r = { from: a, to: Math.max(a, x.to), color: x.color, name: dflt ? this._t(x.name) : x.name }; a = r.to; return r; }).filter((x) => x.to > x.from);
  }
  _wp(m) { const v = parseFloat(String((m && m.peak_w) == null ? '' : m.peak_w).replace(',', '.')); return v > 0 ? v : 0; }
  /* rendimento = potenza attuale / potenza di picco (Wp); la metà superiore del bordo del cerchio diventa l'indicatore */
  _mring(w, wp) {
    const B = this._mbands(); if (!B || !B.length || !(wp > 0)) return null;
    const pc = fvClamp((w || 0) / wp * 100, 0, 100); const bd = B.find((x) => pc >= x.from && pc <= x.to) || B[0];
    return { pc: Math.round(pc), col: bd.color, nm: bd.name, B, wp, raw: pc };
  }
  _ringSvg(rg) {
    if (!rg) return ''; const r = 47; const pt = (q) => { const a = Math.PI - q * Math.PI; return [(50 + r * Math.cos(a)).toFixed(2), (50 - r * Math.sin(a)).toFixed(2)]; };
    const arc = (a, b) => { const p = pt(a); const q = pt(b); return `M${p[0]} ${p[1]}A${r} ${r} 0 0 1 ${q[0]} ${q[1]}`; };
    const bands = rg.B.map((x) => `<path d="${arc(x.from / 100, x.to / 100)}" fill="none" stroke="${x.color}" stroke-opacity=".32" stroke-width="6"/>`).join('');
    const ticks = rg.B.slice(1).map((x) => { const a = Math.PI - x.from / 100 * Math.PI; return `<line x1="${(50 + 43 * Math.cos(a)).toFixed(2)}" y1="${(50 - 43 * Math.sin(a)).toFixed(2)}" x2="${(50 + 51 * Math.cos(a)).toFixed(2)}" y2="${(50 - 51 * Math.sin(a)).toFixed(2)}" stroke="#06090f" stroke-width="1.6"/>`; }).join('');
    const vs = rg.raw > .5 ? rg.B.filter((x) => rg.raw > x.from).map((x) => `<path d="${arc(x.from / 100, Math.min(x.to, rg.raw) / 100)}" fill="none" stroke="${x.color}" stroke-width="6" style="filter:drop-shadow(0 0 4px ${x.color})"/>`).join('') : '';
    return `<svg class="rg" viewBox="0 0 100 100" aria-hidden="true">${bands}${ticks}${vs}</svg>`;
  }
  _rtxt(rg) { if (!rg) return ''; const wp = rg.wp; return ' · ' + this._t('RENDIMENTO {0} % DI {1}', rg.pc, wp >= 1000 ? this._f(wp / 1000, 2) + ' kWp' : Math.round(wp) + ' Wp') + (rg.nm ? ' · ' + String(rg.nm).toUpperCase() : ''); }
  _V(a, b) { const m = (a[1] + b[1]) / 2; return `M${a[0]} ${a[1]}C${a[0]} ${m} ${b[0]} ${m} ${b[0]} ${b[1]}`; }
  _smp() { const s = this._config.solar; const nm0 = s.name && s.name !== this._t('Solare') ? s.name : ''; const L = [{ cfg: s, i: 0, name: nm0 || 'MPPT 1' }]; [['mppt2', 7, 'MPPT 2'], ['mppt3', 8, 'MPPT 3'], ['mppt4', 9, 'MPPT 4']].forEach(([k, i, nm]) => { const m = s[k]; if (m && m.entity) L.push({ cfg: m, i, name: m.name || nm }); }); return L; }
  _mppt2On() { const m = this._config.solar.mppt2; return !!(m && m.entity); }
  _bat2On() { const b = this._config.battery2; return !!(b && (b.entity || b.soc_entity)); }
  _batName(i) { const b = i ? this._config.battery2 : this._config.battery; if (!this._bat2On()) return b.name || this._t('Batteria'); return b.name && b.name !== this._t('Batteria') ? b.name : this._t('Batteria {0}', i + 1); }
  _L(a, b) { return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`; }
  _R(p, r) {
    r = r == null ? 18 : r; let s = `M${p[0][0]} ${p[0][1]}`;
    for (let i = 1; i < p.length - 1; i++) {
      const a = p[i - 1]; const b = p[i]; const c = p[i + 1]; const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]); const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]); const q = Math.min(r, l1 / 2, l2 / 2);
      s += `L${(b[0] + (a[0] - b[0]) * q / l1).toFixed(1)} ${(b[1] + (a[1] - b[1]) * q / l1).toFixed(1)}Q${b[0]} ${b[1]} ${(b[0] + (c[0] - b[0]) * q / l2).toFixed(1)} ${(b[1] + (c[1] - b[1]) * q / l2).toFixed(1)}`;
    }
    const z = p[p.length - 1]; return s + `L${z[0]} ${z[1]}`;
  }
  _dk(d) { return d ? `data-act="open" data-kind="${d.kind || 'src'}" data-i="${d.i == null ? '' : d.i}" data-key="${fvEsc(d.key || '')}" data-met="${d.met || 'w'}"` : ''; }
  _nodeHtml(p, W, H, sz, o) {
    const a = o.active; const sp = o.split; const nar = this._narrow;
    /* o.split = due zone cliccabili nello stesso cerchio: sopra la percentuale, sotto la potenza */
    const zone = (cls, d, lab, inner) => (!d ? `<span class="${cls}">${inner}</span>` : `<span class="${cls} zn" ${this._dk(d)} role="button" aria-label="${fvEsc(this._t('Storico {0}', lab))}" style="--zc:${o.col}">${inner}</span>`);
    const vst = o.fs ? ` style="font-size:${o.fs}px"` : '';
    const vs = `<span class="s" style="color:${a ? o.col : 'rgba(255,255,255,.6)'}${o.ss ? ';font-size:' + o.ss + 'px' : ''}">${fvEsc(o.sub)}</span>`;
    const isz = o.is || (nar ? (sp ? 14 : 18) : (sp ? 20 : 22));
    const inner = sp ? zone('zt', sp.top, sp.topLab, fvIcon(o.ic, o.col, isz) + `<span class="v"${vst}>${fvEsc(o.val)}</span>`) + zone('zb', sp.bot, sp.botLab, vs)
      : fvIcon(o.ic, o.col, isz) + `<span class="v"${vst}>${fvEsc(o.val)}</span>` + vs;
    const click = !sp && o.src ? `${this._dk(o.src)} role="button" aria-label="${fvEsc(this._t('Storico {0}', o.lab))}" ` : '';
    return `<div class="nd" ${click}style="${!sp && o.src ? 'cursor:pointer;' : ''}left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(sz / W * 100).toFixed(3)}%;aspect-ratio:1;opacity:${a ? 1 : .62}">
      ${o.wr ? this._wrHtml(o.wp || 'tr') : ''}<div class="c" style="border-color:${a ? o.col : 'rgba(255,255,255,.22)'};box-shadow:${a ? '0 0 26px ' + o.col + '55' : 'none'}">${inner}</div>${this._ringSvg(o.rg)}
      <span class="l"${o.labTop ? ' style="top:auto;bottom:100%;margin-top:0;margin-bottom:6px"' : o.labPos === 'l' ? ' style="top:50%;left:auto;right:100%;transform:translateY(-50%);margin:0 6px 0 0"' : o.labPos === 'r' ? ' style="top:50%;left:100%;transform:translateY(-50%);margin:0 0 0 6px"' : ''}>${fvEsc(o.lab)}</span>${o.eco ? `<span class="eco"><span>${fvEsc(o.eco.t)}</span><b>${fvEsc(o.eco.v)}</b></span>` : ''}${o.un ? `<span class="unc mono${o.unPos === 'ul' ? ' ul' : ''}">${fvEsc(o.un)}</span>` : ''}</div>`;
  }
  /* ---------- sottocarichi ---------- */
  _subs(l) { return (l && Array.isArray(l.sub_loads) ? l.sub_loads : []).filter((x) => x && x.entity).slice(0, FV_MAX_SUB).map((x) => ({ name: this._name(x, this._t('Sottocarico')), entity: x.entity, act: this._actOf(x), w: Math.max(0, this._pw(x.entity) || 0) })); }
  _sbHtml(ref, x, y, sz, nm, col) {
    col = col || '#b28cff';
    return `<button type="button" class="sbg" data-act="sub" data-ref="${ref}" title="${fvEsc(this._t('Sottocarichi'))}" aria-label="${fvEsc(this._t('Sottocarichi {0}', nm))}" style="left:${x.toFixed(3)}%;top:${y.toFixed(3)}%;width:${sz}px;height:${sz}px;border-color:${col};box-shadow:0 0 10px ${col}88"><svg width="${sz < 20 ? 10 : 13}" height="${sz < 20 ? 10 : 13}" viewBox="0 0 24 24" fill="none" stroke="${col}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"/></svg></button>`;
  }
  _subParent(ref) {
    const c = this._config; const p = String(ref || '').split('-');
    if (p[0] === 'l') { const l = c.loads[+p[1]]; return l ? { l, sub: this._t('UTENZA') } : null; }
    if (p[0] === 'm') { const iv = c.inverters[+p[1]]; const l = iv && (iv.loads || [])[+p[2]]; return l ? { l, sub: (iv.name || this._t('Inverter {0}', +p[1] + 1)).toUpperCase() } : null; }
    if (p[0] === 'u') { const iv = c.inverters[+p[1]]; const u = this._upsOf(iv); const l = u && u.loads[+p[2]]; return l ? { l, sub: (u.name || this._t('UPS {0}', +p[1] + 1)).toUpperCase(), col: FV_COL.ups } : null; }
    if (p[0] === 'z') { const z = this._triZones()[+p[1]]; const l = z && z.loads[+p[2]]; return l ? { l, sub: (z.name || this._t('Zona {0}', +p[1] + 1)).toUpperCase() } : null; }
    if (p[0] === 'q') { const u = this._upsOf(c); const l = u && u.loads[+p[1]]; return l ? { l, sub: (u.name || this._t('UPS')).toUpperCase(), col: FV_COL.ups } : null; }
    return null;
  }
  _renderSubPop() {
    const pop = this._$('spop'); const body = this._$('spbody'); if (!pop || !body) return;
    const par = this._subOpen ? this._subParent(this._subOpen) : null; const sb = par ? this._subs(par.l) : [];
    if (!par || !sb.length) { this._popOn(pop, false); return; }
    this._popOn(pop, true);
    const l = par.l; const tw = Math.max(0, this._pw(l.entity) || 0); const tot = Math.max(1, tw); const PAL = ['#7aa8ff', '#5fd0ff', '#ff9ad5', '#ffd24a', '#2ee87a', '#ff8a5c'];
    const rows = sb.map((x, j) => { const c = PAL[j % PAL.length]; const pc = Math.round(x.w / tot * 100); return `<button type="button" class="sbr" data-act="open" data-kind="sub" data-i="${j}" data-key="${fvEsc(this._subOpen)}" aria-label="${fvEsc(this._t('Storico {0}', x.name))}">
      <span style="width:10px;height:10px;flex:none;border-radius:3px;background:${c};box-shadow:0 0 10px ${c}88"></span>
      <span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px"><span style="font-size:14.5px;font-weight:600">${fvEsc(x.name)}</span><span class="mono" style="font-size:9.5px;letter-spacing:.06em;color:rgba(255,255,255,.5)">${this._t('TOCCA PER LO STORICO')}</span></span>
      <span style="display:flex;flex-direction:column;align-items:flex-end;gap:2px"><span style="font-size:16px;font-weight:600;color:${x.w > 5 ? '#fff' : 'rgba(255,255,255,.55)'}">${fvEsc(this._fw(x.w))}</span><span class="mono" style="font-size:10px;color:rgba(255,255,255,.55)">${pc} %</span></span>
      <span style="position:absolute;left:0;bottom:0;height:3px;width:${fvClamp(pc, 0, 100)}%;background:${c};box-shadow:0 0 10px ${c}"></span></button>`; }).join('');
    const rest = Math.max(0, tw - sb.reduce((a, x) => a + (x.w || 0), 0)); const rpc = Math.round(rest / tot * 100);
    const restRow = rest >= 1 ? `<div class="sbr" style="cursor:default;border-style:dashed;border-color:rgba(255,111,181,.45);background:rgba(255,111,181,.06)">
      <span style="width:10px;height:10px;flex:none;border-radius:3px;background:#ff6fb5;box-shadow:0 0 10px #ff6fb588"></span>
      <span style="flex:1;min-width:0;font-size:14.5px;font-weight:600">${fvEsc(this._t('Carichi non monitorati'))}</span>
      <span style="display:flex;flex-direction:column;align-items:flex-end;gap:2px"><span style="font-size:16px;font-weight:600">${fvEsc(this._fw(rest))}</span><span class="mono" style="font-size:10px;color:rgba(255,255,255,.55)">${rpc} %</span></span>
      <span style="position:absolute;left:0;bottom:0;height:3px;width:${fvClamp(rpc, 0, 100)}%;background:#ff6fb5;box-shadow:0 0 10px #ff6fb5"></span></div>` : '';
    const sheet = pop.querySelector('.sheet'); if (sheet) { sheet.style.borderColor = '#b28cff80'; sheet.style.boxShadow = '0 0 50px #b28cff33'; }
    body.innerHTML = `<div style="padding:18px 20px 22px;display:flex;flex-direction:column;gap:12px">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px"><div><div class="mono" style="font-size:11px;letter-spacing:.16em;color:rgba(255,255,255,.7)">${fvEsc(this._t('{0} · SOTTOCARICHI', this._name(l).toUpperCase()))}</div><div class="mono" style="font-size:10px;letter-spacing:.12em;color:rgba(255,255,255,.45);margin-top:2px">${fvEsc(par.sub)} · ${this._t(sb.length === 1 ? '{0} SOTTOCARICO' : '{0} SOTTOCARICHI', sb.length)}</div><div style="font-size:28px;font-weight:700;color:#b28cff;margin-top:4px">${fvEsc(this._fw(tw))}</div></div><button type="button" class="xb" data-act="spclose" aria-label="${this._t('Chiudi')}">${fvIcon('x', '#fff', 16, 2)}</button></div>
      <div style="display:flex;flex-direction:column;gap:8px">${rows}${restRow}</div></div>`;
  }
  /* apertura/chiusura dei popup: zoom che parte dal punto toccato */
  _popOn(pop, on) {
    if (!pop) return; on = !!on; const has = pop.classList.contains('on');
    if (!on) { if (pop._raf) { cancelAnimationFrame(pop._raf); pop._raf = 0; } if (has) pop.classList.remove('on'); return; }
    if (has || pop._raf) return;
    pop._raf = requestAnimationFrame(() => {
      pop._raf = 0; const sh = pop.querySelector('.sheet');
      if (sh) { const o = this._org || { x: innerWidth / 2, y: innerHeight / 2 }; sh.style.transformOrigin = (o.x - sh.offsetLeft).toFixed(0) + 'px ' + (o.y - sh.offsetTop).toFixed(0) + 'px'; }
      pop.classList.add('on');
    });
  }
  _openSub(ref) { this._subOpen = ref; this._renderSubPop(); }
  _closeSel() {
    this._tpf = null; this._renderTd();
    const sb = this._sel && this._sel.kind === 'sub' ? this._sel.key : null;
    this._sel = null; this._sigs.tiles = null; this._update(); if (sb) { if (this._orgSub) this._org = this._orgSub; this._openSub(sb); }
  }
  /* quadrato di un'utenza (modalità multi inverter): icona in alto, quota, nome e potenza istantanea */
  _sqHtml(l, key, p, W, H, sq, w, pct, o) {
    o = o || {}; const on = w > 5; const col = o.col || FV_COL.ind; const cp = !!o.cp; let soc = '';
    const se = cp ? [] : this._socEnts(l).map((x) => x.e); soc = cp ? '' : this._socTxt(se, this._narrow);
    const nm = this._name(l);
    const nsub = this._subs(l).length; const sbg = nsub ? this._sbHtml(o.sub || ('m-' + key.slice(2)), (p[0] + sq / 2) / W * 100, (p[1] - sq / 2) / H * 100, cp ? 20 : this._narrow ? 22 : 26, nm, col) : '';
    const bg = col === FV_COL.ind ? '' : `background:linear-gradient(160deg,${col}22,rgba(8,12,20,.97) 65%);`;
    return `<button type="button" class="sqr${cp ? ' cp' : ''}" ${this._dk(o.dk || { kind: 'mx', key, met: 'w' })} title="${fvEsc(nm)}" aria-label="${fvEsc(this._t('Storico {0}', nm))}" style="left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(sq / W * 100).toFixed(3)}%;${bg}border-color:${on ? col : 'rgba(255,255,255,.22)'};box-shadow:${on ? '0 0 18px ' + col + '44' : 'none'};opacity:${on ? 1 : .62}">
      ${soc ? `<span class="q1" data-soc="${fvEsc(se.join('|'))}"${this._narrow ? ' data-short="1"' : ''}>${fvEsc(soc)}</span>` : ''}${fvIcon(l.icon || 'bolt', col, cp ? 13 : this._narrow ? 14 : 16)}<span class="q2" style="color:${on ? '#fff' : 'rgba(255,255,255,.6)'}">${pct} %</span><span class="q3">${fvEsc(nm)}</span><span class="q4 mono" style="color:${col}">${fvEsc(this._fw(w))}</span><span class="bw"><span class="qb" style="width:${fvClamp(pct, 0, 100)}%;background:${col};box-shadow:0 0 10px ${col}"></span></span>${this._wr('loads', [l.entity]) ? this._wrHtml('bl') : ''}</button>${sbg}`;
  }
  /* riquadro (o riga, su schermo stretto) di un carico trifase: totale, quota e barretta con le 3 fasi */
  _t3Html(x, p, W, H, cw, row, home, tot) {
    const on = x.w > 5; const col = FV_COL.ind; const l = x.l; const nm = this._name(l, this._t('Carico trifase')); const pc = Math.round(x.w / Math.max(1, tot) * 100) + ' %';
    const seg = x.ph.map((v, i) => `<span style="flex:${Math.max(1, v)} 1 0;background:${FV_PC[i]}"></span>`).join(''); const vals = x.ph.map((v, i) => `<span class="mono" style="color:${FV_PC[i]}">${fvEsc(this._fw(v))}</span>`).join('');
    const est = x.est ? `<span class="t3e" title="${fvEsc(this._t('Stimato: totale diviso 3'))}">÷3</span>` : '';
    const pos = `left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(cw / W * 100).toFixed(3)}%;border-color:${on ? col : 'rgba(255,255,255,.22)'};box-shadow:${on ? '0 0 16px rgba(178,140,255,.28)' : 'none'}`;
    if (row) return `<button type="button" class="t3c t3r" ${this._dk({ kind: 'tp', key: 'l-' + x.j })} aria-label="${fvEsc(this._t('Storico {0}', nm))}" style="${pos}"><span class="t3h">${fvIcon(l.icon || 'bolt', col, 13)}<b>${fvEsc(nm)}</b>${est}<i class="mono">${pc}</i><span class="t3w" style="color:${on ? '#fff' : 'rgba(255,255,255,.6)'}">${fvEsc(this._fw(x.w))}</span></span><span class="t3b"><span class="t3s" style="flex:0 0 34%">${seg}</span><span class="t3v" style="flex:1">${vals}</span></span></button>`;
    return `<button type="button" class="t3c" ${this._dk({ kind: 'tp', key: 'l-' + x.j })} aria-label="${fvEsc(this._t('Storico {0}', nm))}" style="${pos}"><span class="t3h">${fvIcon(l.icon || 'bolt', col, 14)}<b>${fvEsc(nm)}</b>${est}</span><span class="t3b"><span class="t3w" style="color:${on ? '#fff' : 'rgba(255,255,255,.6)'}">${fvEsc(this._fw(x.w))}</span><i class="mono">${pc}</i><span class="t3s" style="flex:1">${seg}</span></span><span class="t3v g3">${vals}</span></button>`;
  }
  _t3Lab(p, W, H, w, n3, o) {
    o = o || {}; const t = o.t || this._t3Data();
    if (o.short) { const tx = n3 ? this._t(n3 === 1 ? '{0} carico · da L1 + L2 + L3' : '{0} carichi · da L1 + L2 + L3', n3) : (t.md === 'ph' ? this._t('solo sensori L1 · L2 · L3') : this._t('solo sensore totale')); return `<div class="t3l" style="left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(w / W * 100).toFixed(3)}%"><span class="mono">${this._t('CARICHI TRIFASE')}</span><span>${fvEsc(tx)}</span><span class="t3g">${FV_PC.map((col, i) => `<span class="mono" style="color:${col}"><i style="background:${col}"></i>L${i + 1}</span>`).join('')}</span></div>`; }
    const src = t.md === 'ph' ? this._t('Totale: L1 + L2 + L3') : t.md === 'tot' ? this._t('Totale: sensore totale') : this._t('Totale: somma dei carichi');
    const txt = (n3 ? this._t(n3 === 1 ? '{0} carico alimentato da L1 + L2 + L3' : '{0} carichi alimentati da L1 + L2 + L3', n3) : this._t('Nessun carico trifase inserito')) + ' · ' + src;
    return `<div class="t3l" style="left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(w / W * 100).toFixed(3)}%"><span class="mono">${this._t('CARICHI TRIFASE')}</span><span>${fvEsc(txt)}</span><span class="t3g">${FV_PC.map((col, i) => `<span class="mono" style="color:${col}"><i style="background:${col}"></i>L${i + 1} · INV. ${i + 1}</span>`).join('')}</span></div>`;
  }
  /* triangolo "carichi non monitorati": casa meno la somma delle utenze inserite, con la quota sul consumo */
  _unHtml(p, W, H, sz, o) {
    const col = '#ff6fb5'; const on = o.on; const c = on ? col : 'rgba(255,255,255,.6)';
    return `<div class="un" role="img" aria-label="${fvEsc(this._t('Carichi non monitorati {0}', o.val))}" style="position:absolute;left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(sz / W * 100).toFixed(3)}%;aspect-ratio:100 / 90;transform:translate(-50%,-50%);opacity:${on ? 1 : .55};pointer-events:none">
      <svg viewBox="0 0 100 90" style="position:absolute;inset:0;width:100%;height:100%;overflow:visible;filter:drop-shadow(0 0 ${on ? o.gr : 0}px ${col}99)" aria-hidden="true"><polygon points="${o.inv ? '4,85 96,85 50,4' : '4,5 96,5 50,86'}" fill="rgba(8,12,20,.96)" stroke="${on ? col : 'rgba(255,255,255,.22)'}" stroke-width="2.4" stroke-linejoin="round"/></svg>
      <div style="position:absolute;left:0;right:0;${o.inv ? 'bottom:7%' : 'top:6%'};display:flex;flex-direction:column;align-items:center"><span style="font-size:${o.fs}px;font-weight:700;white-space:nowrap;color:${c}">${fvEsc(o.val)}</span><span style="font-size:${o.ps}px;font-weight:600;white-space:nowrap;color:${c};opacity:.85">${fvEsc(o.pct)}</span></div>
      <span style="position:absolute;left:50%;${o.inv ? 'top:100%;margin-top:3px' : 'bottom:100%'};transform:translateX(-50%);${o.nar ? `margin-bottom:2px;width:46px;white-space:normal;text-align:center;line-height:1.1;font-size:7px;padding:1px 3px;border-radius:7px;background:rgba(8,12,20,.95);border:1px solid rgba(255,111,181,.35)` : `margin-bottom:3px;white-space:nowrap;font-size:${o.ls}px`};color:${c}">${this._t('Carichi non monitorati')}</span></div>`;
  }
  _invHtml(p, W, H, wd, ht, o) {
    const n = this._narrow; const ax = o.ax != null;
    return `<div class="ivb" ${ax ? `data-act="axpop" data-ax="${o.ax}" role="button" aria-label="${fvEsc(this._t('Impostazioni {0}', o.name))}" ` : ''}style="${ax ? 'cursor:pointer;' : ''}left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(wd / W * 100).toFixed(3)}%;aspect-ratio:${wd} / ${ht};padding:${n ? 4 : 8}px;border-radius:${n ? 18 : 20}px">${fvIcon('inv', FV_COL.axp, n ? 14 : 20)}<span class="mono" style="font-size:${n ? 8 : 9.5}px;letter-spacing:${n ? '.1' : '.14'}em;color:#ff8a5c">${fvEsc(o.name)}</span><span style="font-size:${n ? 15 : 18}px;font-weight:700;line-height:1.1">${fvEsc(o.out)}</span><span class="mono" style="font-size:${n ? 7.5 : 9}px;letter-spacing:.04em;color:rgba(255,255,255,.7)">${this._t('IN {0}', fvEsc(o.inn))}</span>${ax ? `<span class="mono" style="font-size:${n ? 6.5 : 8}px;letter-spacing:.1em;color:#ff8a5c;opacity:.85">⚙ ${this._t('IMPOSTAZIONI')}</span>` : ''}</div>`;
  }
  _loadHtml(l, i, w, home, style, o) {
    o = o || {}; const on = w > 5; const pct = Math.round(w / Math.max(1, home) * 100); const col = o.col || FV_COL.ind;
    let sub = o.sub || l.sub || ''; if (!o.sub && l.sub_entity) { const st = this._st(l.sub_entity); if (st) { const u = st.attributes.unit_of_measurement; const nv = parseFloat(st.state); sub = (isNaN(nv) ? st.state : this._f(nv)) + (u ? ' ' + u : ''); } }
    const se = this._socEnts(l).map((x) => x.e); const socT = this._socTxt(se); const subH = socT ? `<span data-soc="${fvEsc(se.join('|'))}" style="color:#2ee87a">${fvEsc(socT)}</span>` : fvEsc(sub); if (socT) sub = socT;
    return `<button type="button" class="ld${o.cp ? ' cp' : ''}" data-act="open" data-kind="${o.kind || 'load'}" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(l)))}" style="${style};border-color:${on ? col : 'rgba(255,255,255,.22)'};box-shadow:${on ? '0 0 22px ' + col + '40' : 'none'};opacity:${on ? 1 : .62};color:#fff${col !== FV_COL.ind ? ';background:linear-gradient(90deg,' + col + '1c,rgba(8,12,20,.97) 55%)' : ''}">
      <span class="ic" style="border-color:${on ? col : 'rgba(255,255,255,.22)'}">${fvIcon(l.icon || 'bolt', col, o.cp ? 15 : 20)}</span>
      <span class="tx"><b>${fvEsc(this._name(l))}</b><i style="color:${on ? col : 'rgba(255,255,255,.6)'}">${subH}${sub ? ' · ' : ''}${pct} %</i></span>
      <span class="vv" style="color:${on ? col : 'rgba(255,255,255,.6)'}">${fvEsc(this._fw(w))}</span><span class="bw"><span class="bar" style="width:${fvClamp(pct, 0, 100)}%;background:${col};box-shadow:0 0 10px ${col}"></span></span>${this._wr('loads', [l.entity]) ? this._wrHtml('tl') : ''}</button>`;
  }
  _loadCircle(l, i, w, style) {
    const on = w > 5; const col = FV_COL.ind; const bd = on ? col : 'rgba(255,255,255,.22)'; const vc = on ? col : 'rgba(255,255,255,.6)';
    const sel = this._sel && this._sel.kind === 'load' && this._sel.i === i;
    return `<button type="button" class="ldc" data-act="open" data-kind="load" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(l)))}" style="${style};opacity:${on ? 1 : .62}">
      <span class="c" style="border-color:${bd};box-shadow:${on ? '0 0 18px ' + col + '55' : 'none'}${sel ? ',0 0 0 2px ' + col : ''}">${fvIcon(l.icon || 'bolt', col, 14)}<span class="v" style="color:${vc}">${fvEsc(this._fw(w))}</span></span>
      <span class="l">${fvEsc(this._name(l))}</span>${this._wr('loads', [l.entity]) ? this._wrHtml('tl') : ''}</button>`;
  }
  _axBox(p, W, H, w, h, o) {
    const n = this._narrow;
    return `<div data-act="axpop" role="button" aria-label="${this._t('Impostazioni inverter')}" style="cursor:pointer;position:absolute;left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(w / W * 100).toFixed(3)}%;aspect-ratio:${w} / ${h};transform:translate(-50%,-50%);padding:${n ? 6 : 14}px;border-radius:${n ? 16 : 22}px;border:1.5px solid ${FV_COL.axp};background:linear-gradient(160deg,rgba(255,138,92,.16),rgba(8,12,20,.97) 60%);box-shadow:0 0 34px rgba(255,138,92,.3);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:${n ? 2 : 4}px;text-align:center">
      ${fvIcon('inv', FV_COL.axp, n ? 20 : 26)}<span class="mono" style="font-size:${n ? 8 : 10}px;letter-spacing:.16em;color:${FV_COL.axp}">${fvEsc(o.name)}</span>
      <span style="font-size:${n ? 14 : 21}px;font-weight:700;white-space:nowrap">${fvEsc(o.inn)}</span>
      <span class="mono" style="font-size:${n ? 8 : 9.5}px;letter-spacing:.06em;color:rgba(255,255,255,.7);white-space:nowrap">${fvEsc(o.sub)}</span>
      <span class="mono" style="font-size:${n ? 8 : 9.5}px;letter-spacing:.06em;color:#5fd0ff;white-space:nowrap">${this._t('OUT {0}', fvEsc(o.out))}</span>
      <span class="mono" style="margin-top:${n ? 1 : 4}px;font-size:${n ? 7 : 8.5}px;letter-spacing:.12em;color:${FV_COL.axp};opacity:.85;white-space:nowrap">⚙ ${n ? this._t('IMPOSTA') : this._t('IMPOSTAZIONI')}</span></div>`;
  }
  _etaChip(d, cap, min) {
    cap = Number(cap);
    if (!(cap > 0) || d.soc == null) return '';
    min = min != null && min !== '' ? Number(min) : 20;
    const fmt = (h) => { const m = Math.round(h * 60); if (m < 1) return '< 1 min'; if (m < 60) return m + ' min'; const hh = Math.floor(m / 60); const mm = m % 60; return hh + ' h' + (mm ? ' ' + mm + ' min' : ''); };
    let t = ''; let col = FV_COL.bat;
    if (d.b > 5) t = d.soc >= 100 ? this._t('BATTERIA PIENA') : this._t('PIENA TRA {0}', fmt((100 - d.soc) / 100 * cap * 1000 / d.b));
    else if (d.b < -5) { col = FV_COL.red; t = d.soc <= min ? this._t('SOTTO IL {0} %', min) : this._t('{0} % TRA {1}', min, fmt((d.soc - min) / 100 * cap * 1000 / -d.b)); }
    else return '';
    return `<span class="chip" style="border-color:${col}66;background:${col}14;color:${col}">${fvEsc(t)}</span>`;
  }
  _renderFlow() {
    if (this._config.mode === 'multi' && this._config.inverters.length) { this._renderMulti(); return; }
    if (this._config.mode === 'tri') { this._renderTri(); return; }
    if (this._upsOf(this._config)) { this._renderFlowUps(); return; }
    const c = this._config; const d = this._flowData(); const nar = this._narrow; const C = FV_COL; const f = d.f;
    const n = c.loads.length; const lr = 25; const bats = d.bats; const nb = bats.length; const dense = n > 8; const dual = d.dual;
    const step = dense && !nar ? 62 : 72;
    const last = 45 + Math.max(0, n - 1) * step; const W = nar ? 360 : 1300; const H = nar ? Math.max(400, last + 60) : 680; const sz = nar ? 62 : 100; const cs = nar ? 62 : 130;
    const cy = nar ? (H - 15) / 2 : 340; const ldH = dense ? 58 : 68; const m0 = ldH / 2 + (dense ? 7 : 18);
    /* solare sopra l'inverter (uno o due MPPT affiancati), rete in linea, batterie affiancate sotto con una sola linea verso l'inverter */
    const P = nar
      ? { sol: [132, cy - 150], m: [[92, cy - 150], [172, cy - 150]], rete: [42, cy], inv: [132, cy], casa: [216, cy], b: nb === 2 ? [[92, cy + 148], [172, cy + 148]] : [[132, cy + 148]] }
      : { sol: [360, 120], m: [[290, 120], [430, 120]], rete: [100, 340], inv: [360, 340], casa: [620, 340], b: nb === 2 ? [[290, 560], [430, 560]] : [[360, 560]] };
    const sm = this._smp(); const nM = dual ? d.ms.length : 1; const msz = nar && nM >= 4 ? 50 : sz;
    const MX = nar ? (nM === 2 ? [92, 172] : nM === 3 ? [62, 132, 202] : [36, 94, 152, 210]) : (nM === 2 ? [290, 430] : nM === 3 ? [220, 360, 500] : [80, 220, 360, 500]);
    P.m = MX.map((x) => [x, nar ? cy - (nM >= 3 ? 172 : 150) : 120]);
    const bcol = d.b < -5 ? C.red : C.bat; const iw = nar ? 74 : 150; const ih = nar ? 102 : 170;
    const lp = c.loads.map((_, k) => nar ? [322, n > 1 ? 45 + k * step : cy] : [1120, n > 1 ? Math.round(m0 + k * (680 - 2 * m0) / (n - 1)) : 340]);
    const E = [];
    const iTop = [P.inv[0], P.inv[1] - ih / 2]; const iBot = [P.inv[0], P.inv[1] + ih / 2]; const mid = [P.inv[0], iBot[1] + (nar ? 31 : 60)];
    const bTop = (p) => [p[0], p[1] - sz / 2];
    if (dual) {
      const jn = [P.inv[0], iTop[1] - (nar ? 34 : 60)];
      E.push(this._edge(this._L(jn, iTop), d.pv, C.sol)); d.ms.forEach((w, k) => E.push(this._edge(this._V([P.m[k][0], P.m[k][1] + msz / 2], jn), w, C.sol)));
    } else E.push(this._edge(this._L([P.sol[0], P.sol[1] + sz / 2], iTop), d.pv, C.sol));
    /* rete: in prelievo la linea va verso l'inverter, in immissione verso la rete */
    const ra = nar ? [73, cy] : [150, 340]; const rb = nar ? [112, cy] : [285, 340];
    E.push(d.g >= 0 ? this._edge(this._L(ra, rb), d.g, C.rete) : this._edge(this._L(rb, ra), -d.g, C.rete));
    if (nar) E.push(this._edge(this._L([169, cy], [184, cy]), d.home, C.casa)); else E.push(this._edge(this._L([435, 340], [555, 340]), d.home, C.casa));
    const to = nb === 1 ? bTop(P.b[0]) : mid;
    E.push(d.b >= 0 ? this._edge(this._L(iBot, to), d.b, bcol) : this._edge(this._L(to, iBot), -d.b, bcol));
    if (nb === 2) bats.forEach((bt, i) => { const top = bTop(P.b[i]); E.push(bt.b >= 0 ? this._edge(this._V(mid, top), bt.b, C.bat) : this._edge(this._V(top, mid), -bt.b, C.red)); });
    const r0 = nar ? 31 : 67; const spd = nar ? (dense ? 6 : 7) : (dense ? 10 : 13);
    c.loads.forEach((l, k) => { const dy = Math.round(fvClamp((k - (n - 1) / 2) * spd, -(r0 - 4), r0 - 4)); E.push(this._edge(this._S([+(P.casa[0] + Math.sqrt(r0 * r0 - dy * dy)).toFixed(1), cy + dy], [lp[k][0] - (nar ? lr + 1 : 148), lp[k][1]]), d.loads[k].w, C.ind)); });
    let unTri = '';
    if (n > 0) {
      const un = Math.max(0, d.home - d.loads.reduce((a, x) => a + x.w, 0)); const on = un > 5; const cr = nar ? 31 : 65; const sz2 = nar ? 54 : 86; const ty = P.casa[1] - (nar ? 78 : 135); const tip = ty + sz2 * 0.43;
      E.push(this._edge(this._L([P.casa[0], P.casa[1] - cr], [P.casa[0], tip]), un, '#ff6fb5', nar ? undefined : { sw: 3, dw: 5 }));
      unTri = this._unHtml([P.casa[0], ty], W, H, sz2, { val: this._fw(un), pct: Math.round(un / Math.max(1, d.home) * 100) + ' %', on, fs: nar ? 10 : 13, ps: nar ? 8 : 10, ls: nar ? 8 : 11.5, gr: nar ? 6 : 10, nar });
    }
    const holes = (dual ? P.m : [P.sol]).map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="${(dual ? msz : sz) / 2 + 2}" fill="#000"/>`).join('') + [P.rete].concat(P.b).map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="${sz / 2 + 2}" fill="#000"/>`).join('') + `<circle cx="${P.casa[0]}" cy="${P.casa[1]}" r="${cs / 2 + 2}" fill="#000"/>`
      + `<rect x="${P.inv[0] - iw / 2 - 1}" y="${P.inv[1] - ih / 2 - 1}" width="${iw + 2}" height="${ih + 2}" rx="${nar ? 17 : 22}" fill="#000"/>`
      + (nar ? lp.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="${lr + 2}" fill="#000"/>`).join('') : lp.map((p) => `<rect x="${p[0] - 147}" y="${p[1] - ldH / 2}" width="294" height="${ldH}" rx="18" fill="#000"/>`).join(''));
    const volt = d.volt != null ? this._f(d.volt) + ' ' + d.vu : '';
    const fr = c.grid.frequency_entity ? this._raw(c.grid.frequency_entity) : null;
    const batNode = (bt, i) => {
      const cfg = i ? c.battery2 : c.battery; const nm = this._batName(i); const ip = i ? 5 : 2; const col = bt.b < -5 ? C.red : C.bat;
      return this._nodeHtml(P.b[i], W, H, sz, { col, ic: 'bat', val: bt.soc != null ? this._f(bt.soc, 0) + ' %' : '—', sub: cfg.entity ? (bt.b >= 0 ? '+' : '−') + this._fw(Math.abs(bt.b)) : '', lab: nm, active: !!cfg.entity, wr: this._wr('battery', [cfg.entity, cfg.soc_entity]), src: cfg.entity ? { kind: 'src', i: ip, met: 'w' } : (cfg.soc_entity ? { kind: 'src', i: ip, met: 's' } : null),
        split: cfg.entity && cfg.soc_entity ? { top: { kind: 'src', i: ip, met: 's' }, topLab: this._t('{0} carica', nm), bot: { kind: 'src', i: ip, met: 'w' }, botLab: this._t('{0} potenza', nm) } : null });
    };
    const solNode = (pos, val, act, lab, src, wr, rg) => this._nodeHtml(pos, W, H, msz, { col: C.sol, ic: 'sol', val: this._fw(val), sub: rg ? rg.pc + ' %' : dual ? '' : (c.solar.sub || ''), rg, lab, labTop: true, active: act, src, wr });
    const solName = c.solar.name && c.solar.name !== this._t('Solare') ? c.solar.name : ''; const rg1 = dual ? null : this._mring(d.pv, this._wp(c.solar));
    const solNodes = dual
      ? d.ms.map((w, k) => solNode(P.m[k], w, w > 5, sm[k].name, { kind: 'src', i: sm[k].i }, this._wr('mppt', [sm[k].cfg.entity, sm[k].cfg.voltage_entity, sm[k].cfg.current_entity]), this._mring(w, this._wp(sm[k].cfg)))).join('')
      : this._nodeHtml(P.sol, W, H, sz, { col: C.sol, ic: 'sol', val: this._fw(c.solar.entity ? d.pv : null), sub: rg1 ? rg1.pc + ' %' : c.solar.sub || '', rg: rg1, lab: c.solar.name || this._t('Solare'), labTop: true, active: d.pv > 5, src: c.solar.entity ? { kind: 'src', i: 0 } : null, wr: this._wr('mppt', [c.solar.entity, c.solar.voltage_entity, c.solar.current_entity]) });
    const nodes = solNodes
      + this._nodeHtml(P.rete, W, H, sz, { col: C.rete, ic: 'rete', val: (d.g < -5 ? '−' : '') + this._fw(c.grid.entity ? Math.abs(d.g) : null), sub: volt, lab: c.grid.name || this._t('Rete'), active: Math.abs(d.g) > 5, src: c.grid.entity ? { kind: 'src', i: 1 } : null, eco: this._ecoTxt(), wr: this._wr('rete', [c.grid.entity, c.grid.voltage_entity, c.grid.frequency_entity]) })
      + bats.map(batNode).join('')
      + this._axBox(P.inv, W, H, iw, ih, { name: nar ? (this._ul() === 'de' ? 'WR' : this._t('INVERTER')) : (c.axpert.title || this._t('INVERTER')).toUpperCase(), inn: this._fw(d.pv + d.grid + f.bc), sub: nar ? (fr != null ? this._f(fr, 1) + ' Hz' : this._t('IN')) : this._t('IN') + (fr != null ? ' · ' + this._f(fr, 2) + ' Hz' : ''), out: this._fw(d.out) })
      + this._nodeHtml(P.casa, W, H, cs, { col: C.casa, ic: 'casa', val: this._fw(d.home), sub: volt, lab: c.home.name || this._t('Casa'), active: true, wr: this._wr('loads', [c.home.entity]), wp: nar ? 'tl' : 'tr', src: c.home.entity ? { kind: 'src', i: 3 } : null })
      + unTri;
    const tdot = (pos, i, lab, col) => `<button type="button" class="tdot" ${this._dk({ kind: 'src', i, met: 'w' })} title="${fvEsc(lab)}" aria-label="${fvEsc(lab)}" style="left:${(pos[0] / W * 100).toFixed(3)}%;top:${(pos[1] / H * 100).toFixed(3)}%;width:${nar ? 15 : 20}px;height:${nar ? 15 : 20}px;border-color:${col};box-shadow:0 0 8px ${col}77"><i style="background:${col}"></i></button>`;
    const tdots = (dual && c.solar.energy_total_entity ? tdot([P.inv[0], iTop[1] - (nar ? 34 : 60)], 10, this._t('Energia totale MPPT'), C.sol) : '') + (nb === 2 && (c.battery.energy_total_in_entity || c.battery.energy_total_out_entity) ? tdot(mid, 11, this._t('Energia totale batterie'), C.bat) : '');
    const wst = `width:${(294 / W * 100).toFixed(3)}%;aspect-ratio:294 / ${ldH}`;
    const loadsWide = nar ? c.loads.map((l, k) => this._loadCircle(l, k, d.loads[k].w, `left:${(lp[k][0] / W * 100).toFixed(3)}%;top:${(lp[k][1] / H * 100).toFixed(3)}%;width:${(lr * 2 / W * 100).toFixed(3)}%;aspect-ratio:1`)).join('') : c.loads.map((l, k) => this._loadHtml(l, k, d.loads[k].w, d.home, `left:${(lp[k][0] / W * 100).toFixed(3)}%;top:${(lp[k][1] / H * 100).toFixed(3)}%;${wst}`)).join('');
    const sbgs = c.loads.map((l, k) => (this._subs(l).length ? this._sbHtml('l-' + k, nar ? (lp[k][0] + lr * .71) / W * 100 : (lp[k][0] + 147) / W * 100, nar ? (lp[k][1] - lr * .71) / H * 100 : (lp[k][1] - ldH / 2) / H * 100, nar ? 20 : 26, this._name(l)) : '')).join('');
    const body = `<div class="fw ${nar ? 'nr' : ''}" style="aspect-ratio:${W} / ${H};${nar ? 'max-width:420px;margin:0 auto' : ''}"><svg class="flow" viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs><mask id="fvmk"><rect x="-200" y="-200" width="3000" height="3000" fill="#fff"/>${holes}</mask></defs><g mask="url(#fvmk)">${E.join('')}</g></svg>${nodes}${loadsWide}${sbgs}${tdots}</div>`;
    const lc = this.shadowRoot.querySelector('.cols .lc'); if (lc) lc.style.display = nar ? 'none' : '';
    const cl = this.shadowRoot.querySelector('.cols span'); if (cl) cl.textContent = this._t('CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE');
    const empty = !c.solar.entity && !c.grid.entity && !c.battery.entity ? `<div class="empty" style="margin-bottom:12px">${this._t("Apri l'editor della card e collega le entità: fonti, utenze, indicatori, inverter e storico.")}</div>` : '';
    this._setFlow(empty + body);
    this._flowChips(d, dual, bcol);
  }
  /* singolo inverter con l'uscita UPS abilitata: schermo largo = Casa in alto e UPS in basso, ognuna con le sue utenze;
     schermo stretto = batterie a destra dell'inverter, Casa e UPS sotto con le utenze in elenco */
  _renderFlowUps() {
    const c = this._config; const d = this._flowData(); const nar = this._narrow; const C = FV_COL; const f = d.f; const U = this._upsOf(c);
    const n = c.loads.length; const NU = U.loads.length; const bats = d.bats; const nb = bats.length; const dual = d.dual; const sm = this._smp(); const nM = dual ? d.ms.length : 1;
    const bcol = d.b < -5 ? C.red : C.bat; const E = []; const nodes = []; const hc = []; const hr = []; const ed = (dd, w, col, o) => this._eo(dd, w, col, o);
    const volt = d.volt != null ? this._f(d.volt) + ' ' + d.vu : ''; const fr = c.grid.frequency_entity ? this._raw(c.grid.frequency_entity) : null;
    const un = Math.max(0, d.home - d.loads.reduce((a, x) => a + x.w, 0)); const uu = d.uun; const pk = '#ff6fb5';
    let W; let H; let P; let iw; let ih; let sz; let msz; let CR; let cc; let uc;
    const solP = []; const tdots = [];
    if (!nar) {
      const CG = 47; const CY0 = 40; const nl = Math.max(n, 3); const CYU = CY0 + nl * CG + 60;
      W = 1300; H = Math.round(Math.max(680, CYU + Math.max(0, NU - 1) * CG + 44, CYU + Math.max(0, NU - 1) / 2 * CG + 150)); const OY = (H - 680) / 2; const Y = (v) => v + OY;
      sz = 100; msz = 100; iw = 150; ih = 170; CR = 55; cc = [620, CY0 + (nl - 1) / 2 * CG]; uc = [620, CYU + Math.max(0, NU - 1) / 2 * CG];
      const MX = nM === 2 ? [290, 430] : nM === 3 ? [220, 360, 500] : [80, 220, 360, 500];
      P = { sol: [360, Y(120)], m: MX.map((x) => [x, Y(120)]), rete: [100, Y(340)], inv: [360, Y(340)], b: nb === 2 ? [[290, Y(560)], [430, Y(560)]] : [[360, Y(560)]] };
      const iTop = [360, Y(255)]; const iBot = [360, Y(425)]; const mid = [360, Y(485)];
      if (dual) { const jn = [360, Y(195)]; E.push(ed(this._L(jn, iTop), d.pv, C.sol)); d.ms.forEach((w, k) => E.push(ed(this._V([P.m[k][0], P.m[k][1] + msz / 2], jn), w, C.sol))); if (c.solar.energy_total_entity) tdots.push([jn, 10, this._t('Energia totale MPPT'), C.sol]); }
      else E.push(ed(this._L([360, Y(170)], iTop), d.pv, C.sol));
      E.push(d.g >= 0 ? ed(this._L([150, Y(340)], [285, Y(340)]), d.g, C.rete) : ed(this._L([285, Y(340)], [150, Y(340)]), -d.g, C.rete));
      const to = nb === 1 ? [360, Y(510)] : mid; E.push(d.b >= 0 ? ed(this._L(iBot, to), d.b, bcol) : ed(this._L(to, iBot), -d.b, bcol));
      if (nb === 2) { bats.forEach((bt, i) => { const top = [P.b[i][0], P.b[i][1] - sz / 2]; E.push(bt.b >= 0 ? ed(this._V(mid, top), bt.b, C.bat) : ed(this._V(top, mid), -bt.b, C.red)); }); if (c.battery.energy_total_in_entity || c.battery.energy_total_out_entity) tdots.push([mid, 11, this._t('Energia totale batterie'), C.bat]); }
      E.push(ed(this._S([435, Y(310)], [cc[0] - CR, cc[1]]), d.home, C.casa, { sw: 3, dw: 5 }), ed(this._S([435, Y(370)], [uc[0] - CR, uc[1]]), d.upw, C.ups, { sw: 3, dw: 5 }));
      /* utenze compatte: casa sopra, UPS sotto */
      const card = (l, k, w, y, ctr, col, kind, base, sub, cnt) => {
        const p = [1120, y]; const dy = Math.round((k - (cnt - 1) / 2) * 8);
        E.push(ed(this._S([+(ctr[0] + Math.sqrt(CR * CR - dy * dy)).toFixed(1), ctr[1] + dy], [p[0] - 148, p[1]]), w, col));
        nodes.push(this._loadHtml(l, k, w, base, `left:${(p[0] / W * 100).toFixed(3)}%;top:${(p[1] / H * 100).toFixed(3)}%;width:${(294 / W * 100).toFixed(3)}%;aspect-ratio:294 / 40`, { cp: true, col, kind, sub: col === C.ups ? this._t('UPS') : '' }));
        if (this._subs(l).length) nodes.push(this._sbHtml(sub, (p[0] + 147) / W * 100, (p[1] - 20) / H * 100, 22, this._name(l), col));
        hr.push({ x: p[0] - 147, y: p[1] - 20, w: 294, h: 40, rx: 12 });
      };
      const PS1 = fvPct(c); c.loads.forEach((l, k) => card(l, k, d.loads[k].w, CY0 + k * CG, cc, C.ind, 'load', this._pctB(PS1.l, d.home, d.home, d.out, d.out), 'l-' + k, n));
      const ub = this._pctB(PS1.u, d.upw, d.upw, d.out, d.out);
      U.loads.forEach((l, k) => card(l, k, d.uls[k].w, CYU + k * CG, uc, C.ups, 'upl', ub, 'q-' + k, NU));
      if (n) { const TS = 70; E.push(ed(this._L([cc[0], cc[1] - CR], [cc[0], cc[1] - CR - 8]), un, pk, { sw: 3, dw: 5 })); nodes.push(this._unHtml([cc[0], cc[1] - CR - 8 - TS * .45], W, H, TS, { val: this._fw(un), pct: Math.round(un / this._pctB(fvPct(c).nl, d.home, d.home, d.out, d.out) * 100) + ' %', on: un > 5, fs: 11.5, ps: 9, ls: 10.5, gr: 10 })); }
      if (NU) { const US = 64; E.push(ed(this._L([uc[0], uc[1] + CR], [uc[0], uc[1] + CR + 8]), uu, pk, { sw: 3, dw: 5 })); nodes.push(this._unHtml([uc[0], uc[1] + CR + 8 + US * .45], W, H, US, { inv: true, val: this._fw(uu), pct: Math.round(uu / this._pctB(fvPct(c).nu, d.upw, d.upw, d.out, d.out) * 100) + ' %', on: uu > 5, fs: 11, ps: 9, ls: 10.5, gr: 10 })); }
    } else {
      /* schermo stretto: tutto spostato in alto, inverter più a destra per centrare i flussi */
      const IX = 180; const cy = nM >= 3 ? 232 : 220; const RS = 40; const RY0 = cy + 240; const r = 28;
      W = 360; H = RY0 + Math.max(n + 1, NU + 1, 11) * RS + 10; sz = 62; msz = nM >= 4 ? 50 : 58; iw = 74; ih = 102; CR = r; cc = [90, cy + 170]; uc = [270, cy + 170];
      const MX = nM === 2 ? [140, 220] : nM === 3 ? [110, 180, 250] : [93, 151, 209, 267]; const MY = nM >= 3 ? cy - 172 : cy - 150;
      P = { sol: [IX, cy - 150], m: MX.map((x) => [x, MY]), rete: [70, cy], inv: [IX, cy], b: nb === 2 ? [[300, cy - 54], [300, cy + 54]] : [[300, cy]] };
      if (dual) { const jn = [IX, cy - 82]; E.push(ed(this._L(jn, [IX, cy - 51]), d.pv, C.sol)); d.ms.forEach((w, k) => E.push(ed(this._V([P.m[k][0], P.m[k][1] + msz / 2 + 4], jn), w, C.sol))); if (c.solar.energy_total_entity) tdots.push([jn, 10, this._t('Energia totale MPPT'), C.sol]); }
      else E.push(ed(this._L([IX, cy - 121], [IX, cy - 51]), d.pv, C.sol));
      E.push(d.g >= 0 ? ed(this._L([99, cy], [143, cy]), d.g, C.rete) : ed(this._L([143, cy], [99, cy]), -d.g, C.rete));
      const pl = (pts, w, col) => { const q = w >= 0 ? pts : pts.slice().reverse(); return ed('M' + q.map((p) => p.join(' ')).join('L'), Math.abs(w), w < -5 ? C.red : col); };
      if (nb === 1) E.push(pl([[217, cy], [269, cy]], d.b, C.bat));
      else { E.push(pl([[217, cy], [243, cy]], d.b, C.bat), pl([[243, cy], [243, cy - 54], [269, cy - 54]], bats[0].b, C.bat), pl([[243, cy], [243, cy + 54], [269, cy + 54]], bats[1].b, C.bat)); if (c.battery.energy_total_in_entity || c.battery.energy_total_out_entity) tdots.push([[243, cy], 11, this._t('Energia totale batterie'), C.bat]); }
      E.push(ed('M' + IX + ' ' + (cy + 51) + 'L' + IX + ' ' + (cy + 105) + 'L90 ' + (cy + 105) + 'L90 ' + (cy + 140), d.home, C.casa, { sw: 2.2, dw: 3.8 }), ed('M' + IX + ' ' + (cy + 105) + 'L270 ' + (cy + 105) + 'L270 ' + (cy + 140), d.upw, C.ups, { sw: 2.2, dw: 3.8 }));
      const RW = 152;
      const list = (items, ctr, sx, col, tb, base, mk, unw, unB) => {
        const yl = RY0 + items.length * RS;
        E.push(ed('M' + ctr[0] + ' ' + (ctr[1] + r) + 'L' + ctr[0] + ' ' + (RY0 - 26) + 'L' + sx + ' ' + (RY0 - 26) + 'L' + sx + ' ' + yl, base, col, { sw: 2, dw: 3.6 }));
        items.forEach((o, k) => { const y = RY0 + k * RS; E.push(ed(this._L([sx, y], [sx + 8, y]), o.w, col)); nodes.push(this._rowHtml(Object.assign({ x: sx + 8, y, rw: RW, rh: 32, col, tb }, mk(o, k)), W, H)); hr.push({ x: sx + 8, y: y - 16, w: RW, h: 32, rx: 10 }); });
        E.push(ed(this._L([sx, yl], [sx + 8, yl]), unw, pk)); nodes.push(this._rowHtml({ un: true, x: sx + 8, y: yl, rw: RW, rh: 32, w: unw, pct: Math.round(unw / Math.max(1, unB || base) * 100) }, W, H)); hr.push({ x: sx + 8, y: yl - 16, w: RW, h: 32, rx: 10 });
      };
      const PS2 = fvPct(c); const ub = this._pctB(PS2.u, d.upw, d.upw, d.out, d.out); const lb = this._pctB(PS2.l, d.home, d.home, d.out, d.out);
      list(c.loads.map((l, k) => ({ l, w: d.loads[k].w })), cc, 12, C.ind, 'rgba(178,140,255,.12)', d.home, (o, k) => ({ l: o.l, w: o.w, pct: Math.round(o.w / lb * 100), dk: { kind: 'load', i: k }, sub: this._subs(o.l).length ? 'l-' + k : '' }), un, this._pctB(PS2.nl, d.home, d.home, d.out, d.out));
      list(U.loads.map((l, k) => ({ l, w: d.uls[k].w })), uc, 190, C.ups, 'rgba(51,224,200,.11)', d.upw, (o, k) => ({ l: o.l, w: o.w, pct: Math.round(o.w / ub * 100), dk: { kind: 'upl', i: k }, sub: this._subs(o.l).length ? 'q-' + k : '' }), uu, this._pctB(PS2.nu, d.upw, d.upw, d.out, d.out));
    }
    const solNode = (pos, val, act, lab, src, wr, rg) => this._nodeHtml(pos, W, H, msz, { col: C.sol, ic: 'sol', val: this._fw(val), sub: rg ? rg.pc + ' %' : dual ? '' : (c.solar.sub || ''), rg, lab, labTop: true, active: act, src, wr });
    if (dual) d.ms.forEach((w, k) => { nodes.push(solNode(P.m[k], w, w > 5, sm[k].name, { kind: 'src', i: sm[k].i }, this._wr('mppt', [sm[k].cfg.entity, sm[k].cfg.voltage_entity, sm[k].cfg.current_entity]), this._mring(w, this._wp(sm[k].cfg)))); hc.push([P.m[k][0], P.m[k][1], msz / 2 + 2]); });
    else { const rg = this._mring(d.pv, this._wp(c.solar)); nodes.push(this._nodeHtml(P.sol, W, H, sz, { col: C.sol, ic: 'sol', val: this._fw(c.solar.entity ? d.pv : null), sub: rg ? rg.pc + ' %' : (c.solar.sub || ''), rg, lab: c.solar.name || this._t('Solare'), labTop: true, active: d.pv > 5, src: c.solar.entity ? { kind: 'src', i: 0 } : null, wr: this._wr('mppt', [c.solar.entity, c.solar.voltage_entity, c.solar.current_entity]) })); hc.push([P.sol[0], P.sol[1], sz / 2 + 2]); }
    nodes.push(this._nodeHtml(P.rete, W, H, sz, { col: C.rete, ic: 'rete', val: (d.g < -5 ? '−' : '') + this._fw(c.grid.entity ? Math.abs(d.g) : null), sub: volt, lab: c.grid.name || this._t('Rete'), active: Math.abs(d.g) > 5, src: c.grid.entity ? { kind: 'src', i: 1 } : null, eco: this._ecoTxt(), wr: this._wr('rete', [c.grid.entity, c.grid.voltage_entity, c.grid.frequency_entity]) })); hc.push([P.rete[0], P.rete[1], sz / 2 + 2]);
    bats.forEach((bt, i) => {
      const cfg = i ? c.battery2 : c.battery; const nm = this._batName(i); const ip = i ? 5 : 2; const col = bt.b < -5 ? C.red : C.bat;
      nodes.push(this._nodeHtml(P.b[i], W, H, sz, { col, ic: 'bat', val: bt.soc != null ? this._f(bt.soc, 0) + ' %' : '—', sub: cfg.entity ? (bt.b >= 0 ? '+' : '−') + this._fw(Math.abs(bt.b)) : '', lab: nm, active: !!cfg.entity, wr: this._wr('battery', [cfg.entity, cfg.soc_entity]), src: cfg.entity ? { kind: 'src', i: ip, met: 'w' } : (cfg.soc_entity ? { kind: 'src', i: ip, met: 's' } : null),
        split: cfg.entity && cfg.soc_entity ? { top: { kind: 'src', i: ip, met: 's' }, topLab: this._t('{0} carica', nm), bot: { kind: 'src', i: ip, met: 'w' }, botLab: this._t('{0} potenza', nm) } : null }));
      hc.push([P.b[i][0], P.b[i][1], sz / 2 + 2]);
    });
    nodes.push(this._axBox(P.inv, W, H, iw, ih, { name: nar ? (this._ul() === 'de' ? 'WR' : this._t('INVERTER')) : (c.axpert.title || this._t('INVERTER')).toUpperCase(), inn: this._fw(d.pv + d.grid + f.bc), sub: nar ? (fr != null ? this._f(fr, 1) + ' Hz' : this._t('IN')) : this._t('IN') + (fr != null ? ' · ' + this._f(fr, 2) + ' Hz' : ''), out: this._fw(d.out) }));
    hr.push({ x: P.inv[0] - iw / 2 - 1, y: P.inv[1] - ih / 2 - 1, w: iw + 2, h: ih + 2, rx: nar ? 17 : 22 });
    const cso = nar ? { fs: 12, ss: 6.5, is: 15 } : { fs: 17, ss: 9, is: 22 };
    nodes.push(this._nodeHtml(cc, W, H, CR * 2, Object.assign({ col: C.casa, ic: 'casa', val: this._fw(d.home), sub: nar ? '' : volt, lab: c.home.name || this._t('Casa'), active: true, wr: this._wr('loads', [c.home.entity]), wp: 'tl', src: c.home.entity ? { kind: 'src', i: 3 } : null, labPos: nar ? 'l' : '' }, cso)));
    nodes.push(this._nodeHtml(uc, W, H, CR * 2, Object.assign({ col: C.ups, ic: 'ups', val: this._fw(d.upw), sub: nar ? '' : this._t('USCITA UPS'), lab: U.name || this._t('UPS'), active: d.upw > 5, wr: this._wr('loads', [U.entity]), wp: 'tr', src: { kind: 'su', key: 'u' }, labTop: !nar, labPos: nar ? 'r' : '' }, cso)));
    hc.push([cc[0], cc[1], CR + 2], [uc[0], uc[1], CR + 2]);
    const tdot = (pos, i, lab, col) => `<button type="button" class="tdot" ${this._dk({ kind: 'src', i, met: 'w' })} title="${fvEsc(lab)}" aria-label="${fvEsc(lab)}" style="left:${(pos[0] / W * 100).toFixed(3)}%;top:${(pos[1] / H * 100).toFixed(3)}%;width:${nar ? 15 : 20}px;height:${nar ? 15 : 20}px;border-color:${col};box-shadow:0 0 8px ${col}77"><i style="background:${col}"></i></button>`;
    const holes = hc.map((h) => `<circle cx="${h[0]}" cy="${h[1]}" r="${h[2]}" fill="#000"/>`).join('') + hr.map((h) => `<rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="${h.rx}" fill="#000"/>`).join('');
    const body = `<div class="fw ${nar ? 'nr' : ''}" style="aspect-ratio:${W} / ${H};${nar ? 'max-width:420px;margin:0 auto' : ''}"><svg class="flow" viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs><mask id="fvmk" maskUnits="userSpaceOnUse" x="-200" y="-200" width="${W + 400}" height="${H + 400}"><rect x="-200" y="-200" width="${W + 400}" height="${H + 400}" fill="#fff"/>${holes}</mask></defs><g mask="url(#fvmk)">${this._edges(E, nar ? 7 : 10)}</g></svg>${nodes.join('')}${tdots.map((t) => tdot(...t)).join('')}</div>`;
    const lc = this.shadowRoot.querySelector('.cols .lc'); if (lc) lc.style.display = nar ? 'none' : '';
    const cl = this.shadowRoot.querySelector('.cols span'); if (cl) cl.textContent = this._t('CATENA ENERGETICA · FONTI › INVERTER › CASA › UTENZE');
    const empty = !c.solar.entity && !c.grid.entity && !c.battery.entity ? `<div class="empty" style="margin-bottom:12px">${this._t("Apri l'editor della card e collega le entità: fonti, utenze, indicatori, inverter e storico.")}</div>` : '';
    this._setFlow(empty + body);
    this._flowChips(d, dual, bcol);
  }
  _flowChips(d, dual, bcol) {
    const c = this._config; const C = FV_COL;
    const chip = (t, col) => `<span class="chip" style="border-color:${col}66;background:${col}14;color:${col}">${fvEsc(t)}</span>`;
    this._$('chips').innerHTML = chip((dual ? this._t('SOLARE') : (c.solar.name || this._t('SOLARE'))).toUpperCase() + ' ' + this._fw(c.solar.entity ? d.pv : null), C.sol) + chip(this._t('RETE') + ' ' + (d.g < -5 ? '↑ ' : '↓ ') + this._fw(c.grid.entity ? Math.abs(d.g) : null), C.rete) + chip(this._t('BATTERIA') + ' ' + (d.soc != null ? this._f(d.soc, 0) + ' %' : '—'), bcol) + this._etaChip(d, c.battery.capacity_kwh, c.battery.min_soc) + this._blChip();
  }
  /* ---------- inverter trifase (un inverter con 3 fasi d'uscita: una zona per fase + uscita trifase) ---------- */
  _triZones() { const T = this._config.tri || {}; return [0, 1, 2].map((i) => { const z = (Array.isArray(T.zones) ? T.zones[i] : null) || {}; return Object.assign({}, z, { loads: (Array.isArray(z.loads) ? z.loads : []).filter((l) => l && typeof l === 'object').slice(0, FV_MAX_ZONE) }); }); }
  _triData() {
    const c = this._config; const T = c.tri || {}; const n = (v) => (v == null ? 0 : v); const sum = (a) => a.reduce((s, x) => s + x, 0);
    const sm = this._smp(); const ms = sm.map((x) => Math.max(0, n(this._pw(x.cfg.entity)))); const pv = sum(ms);
    let b = n(this._pw(c.battery.entity)); if (c.battery.charging_positive === false) b = -b;
    const neg = c.grid.import_positive === false; const gpe = [1, 2, 3].map((k) => c.grid['l' + k + '_entity']); let gph = gpe.every(Boolean) ? gpe.map((e) => n(this._pw(e)) * (neg ? -1 : 1)) : null;
    const g = c.grid.entity ? n(this._pw(c.grid.entity)) * (neg ? -1 : 1) : gph ? sum(gph) : 0;
    const t3 = this._t3Data();
    /* zona = ramo della sua fase: il sensore di zona misura anche la quota dei carichi trifase; senza sensore è la somma delle utenze più la quota trifase */
    const zones = this._triZones().map((z, i) => { const loads = z.loads.map((l) => ({ w: Math.max(0, n(this._pw(l.entity))) })); const ls = sum(loads.map((x) => x.w)); const sh = t3.show ? Math.max(0, t3.ph[i]) : 0; const zs = z.entity ? this._pw(z.entity) : null; const w = zs != null ? Math.max(0, zs) : ls + sh; return { z, loads, w, sh, un: Math.max(0, w - ls - sh) }; });
    const op = T.output || {}; const ope = [1, 2, 3].map((k) => op['l' + k + '_entity']);
    const outPh = [0, 1, 2].map((i) => (ope[i] ? Math.max(0, n(this._pw(ope[i]))) : zones[i].w));
    const out = op.entity ? Math.max(0, n(this._pw(op.entity))) : sum(outPh);
    if (!gph) gph = null;
    return { pv, ms, sm, b, soc: this._raw(c.battery.soc_entity), g, gph, t3, zones, outPh, out, home: out, inn: pv + Math.max(0, g) + Math.max(0, -b) };
  }
  _renderTri() {
    const c = this._config; const nar = this._narrow; const C = FV_COL; const PC = FV_PC; const d = this._triData(); const T = d.t3; const tot = d.out;
    const E = []; const nodes = []; const hc = []; const hr = []; const ed = (dd, w, col, o) => E.push(this._eo(dd, w, col, o)); const fw = (v) => this._fw(v);
    /* ogni zona comprende la quota dei carichi trifase della sua fase: i carichi trifase partono dalle utenze delle zone */
    const x3 = (i) => (T.show ? Math.max(0, T.ph[i]) : 0); const ZT = (i) => d.zones[i].w; const PS = fvPct(c); const AN = [];
    const L3 = T.loads; const n3 = L3.length; const zl = (i) => d.zones[i].z.loads; const ZW = (i) => d.zones[i].loads.reduce((a, x) => a + x.w, 0) + x3(i);
    const zbase = (i) => (PS.l === 'all' ? tot : ZT(i)); const unpct = (i) => Math.round(d.zones[i].un / Math.max(1, PS.nl === 'all' ? tot : ZT(i)) * 100);
    const sm = d.sm; const NM = sm.length; let W; let H;
    let nd; let tile; let card;
    const mkNodes = () => {
      nd = (p, s, o) => { nodes.push(this._nodeHtml(p, W, H, s, o)); hc.push([p[0], p[1], s / 2 + 2]); };
      tile = (x, y, s, z, k) => { const l = zl(z)[k]; const w = d.zones[z].loads[k].w; nodes.push(this._sqHtml(l, 'l-' + z + '-' + k, [x, y], W, H, s, w, Math.round(w / Math.max(1, zbase(z)) * 100), { cp: s < 70, dk: { kind: 'tr', key: 'l-' + z + '-' + k }, sub: 'z-' + z + '-' + k })); hr.push({ x: x - s / 2, y: y - s / 2, w: s, h: s, rx: 12 }); };
      card = (x, y, w, q, row) => { nodes.push(this._t3Html(q, [x, row ? y : y + 1], W, H, w, row, tot, tot)); hr.push(row ? { x: x - w / 2, y: y - 24, w, h: 48, rx: 12 } : { x: x - w / 2, y, w, h: 92, rx: 13 }); };
    };
    const gO = () => ({ col: C.rete, ic: 'rete', val: (d.g < -5 ? '−' : '') + fw(Math.abs(d.g)), sub: 'L1 · L2 · L3', lab: c.grid.name || this._t('Rete Enel trifase'), active: Math.abs(d.g) > 5, eco: this._ecoTxt(), wr: this._wr('rete', [c.grid.entity, c.grid.l1_entity, c.grid.l2_entity, c.grid.l3_entity]), src: { kind: 'tr', key: 'g' } });
    const mO = (j) => { const rg = this._mring(d.ms[j], this._wp(sm[j].cfg)); return { col: C.sol, ic: 'sol', val: fw(d.ms[j]), sub: rg ? rg.pc + ' %' : '', rg, lab: sm[j].name, labTop: true, active: d.ms[j] > 5, wr: this._wr('mppt', [sm[j].cfg.entity, sm[j].cfg.voltage_entity, sm[j].cfg.current_entity]), src: { kind: 'src', i: sm[j].i } }; };
    const bc = c.battery; const bnm = bc.name && bc.name !== this._t('Batteria') ? bc.name : this._t('Batteria');
    const bO = () => ({ col: d.b < -5 ? C.red : C.bat, ic: 'bat', val: d.soc != null ? this._f(d.soc, 0) + ' %' : '—', sub: bc.entity ? (d.b >= 0 ? '+' : '−') + fw(Math.abs(d.b)) : '', lab: bnm, active: !!(bc.entity || bc.soc_entity), wr: this._wr('battery', [bc.entity, bc.soc_entity]), src: bc.entity ? { kind: 'src', i: 2, met: 'w' } : (bc.soc_entity ? { kind: 'src', i: 2, met: 's' } : null), split: bc.entity && bc.soc_entity ? { top: { kind: 'src', i: 2, met: 's' }, topLab: this._t('{0} carica', bnm), bot: { kind: 'src', i: 2, met: 'w' }, botLab: this._t('{0} potenza', bnm) } : null });
    const bE = (a, b) => (d.b >= 0 ? ed(this._L(a, b), d.b, C.bat) : ed(this._L(b, a), -d.b, C.red));
    const zO = (i) => { const z = d.zones[i].z; return { col: C.casa, ic: 'casa', val: fw(ZT(i)), sub: 'L' + (i + 1) + ' · ' + Math.round(ZT(i) / Math.max(1, tot) * 100) + ' %', lab: z.name || this._t('Zona {0}', i + 1), active: true, wr: this._wr('loads', [z.entity]), un: zl(i).length && z.entity ? this._t('non mon. {0} · {1} %', fw(d.zones[i].un), unpct(i)) : '', src: { kind: 'tr', key: 'z-' + i } }; };
    const tN = () => ({ col: C.ind, ic: 'plug', val: fw(T.tot), sub: '3F · ' + Math.round(T.tot / Math.max(1, tot) * 100) + ' %', lab: (c.three_phase && c.three_phase.name) || this._t('Uscita trifase'), active: T.tot > 5, src: { kind: 'tp', key: 'hub' } });
    const invB = (x, y, w, h) => { const axOn = ['controls', 'switches', 'readings'].some((k) => (c.axpert[k] || []).some((q) => q && q.entity)); nodes.push(`<div class="ivb tri"${axOn ? ` data-act="axpop" role="button" aria-label="${fvEsc(this._t('Impostazioni inverter'))}"` : ''} style="${axOn ? 'cursor:pointer;' : ''}left:${(x / W * 100).toFixed(3)}%;top:${(y / H * 100).toFixed(3)}%;width:${(w / W * 100).toFixed(3)}%;aspect-ratio:${w} / ${h};padding:${nar ? 4 : 8}px;border-radius:${nar ? 18 : 20}px">${fvIcon('inv', C.axp, nar ? 14 : 20)}<span class="mono" style="font-size:${nar ? 7.5 : 9}px;letter-spacing:.12em;color:#ff8a5c">${fvEsc((c.axpert.title && c.axpert.title !== this._t('Inverter') ? c.axpert.title : this._t('INVERTER TRIFASE')).toUpperCase())}</span><span style="font-size:${nar ? 15 : 19}px;font-weight:700;line-height:1.1">${fvEsc(fw(d.out))}</span><span class="mono" style="font-size:${nar ? 7.5 : 9}px;color:rgba(255,255,255,.7)">${this._t('IN {0}', fvEsc(fw(d.inn)))}</span><button type="button" class="mono ivp" ${this._dk({ kind: 'tp', key: 'tout' })} aria-label="${fvEsc(this._t('Storico {0}', this._t('Uscita per fase')))}" style="font-size:${nar ? 7.5 : 9}px">${d.outPh.map((v, i) => `<span style="color:${PC[i]}">${fvEsc(fw(v))}</span>`).join(' · ')}</button>${axOn ? `<span class="mono" style="margin-top:2px;font-size:${nar ? 7 : 8.5}px;letter-spacing:.12em;color:#ff8a5c;opacity:.85">⚙ ${nar ? this._t('IMPOSTA') : this._t('IMPOSTAZIONI')}</span>` : ''}</div>`); hr.push({ x: x - w / 2, y: y - h / 2, w, h, rx: 20 }); };
    if (!nar) {
      /* C · barra di distribuzione: l'uscita dell'inverter alimenta una barra con le 3 fasi; da ogni fase parte la sua zona, l'uscita trifase prende tutte e tre le fasi */
      const DY = -90; const y = (v) => v + DY; const R3 = Math.ceil(n3 / 2);
      /* le 3 linee verso l'uscita trifase scendono subito a destra dell'utenza più a destra: con molte utenze la card si allarga un poco */
      const NZ0 = Math.max(0, ...[0, 1, 2].map((i) => zl(i).length)); const MXR = NZ0 ? 975 + (Math.min(NZ0, 4) - 1) * 86 + 38 : 875; const LB = MXR + 22; const LX = [LB + 32, LB + 16, LB]; W = Math.max(1300, LB + 46); H = Math.max(y(1010), R3 ? y(854 + (R3 - 1) * 120 + 92) + 40 : y(1010)); mkNodes();
      const BX = [612, 620, 628]; const ZY = [220, 450, 680].map(y); const ZX = 820; const OY = y(900); const IY = y(520);
      nd([90, IY], 110, gO()); ed(this._L([145, IY], [315, IY]), d.g, C.rete); if (d.g < -5) E[E.length - 1] = this._eo(this._L([315, IY], [145, IY]), -d.g, C.rete);
      sm.forEach((m, i) => { const sp = NM > 2 ? 105 : 140; const x = 400 + (i - (NM - 1) / 2) * sp; const r = NM > 2 ? 32 : 35; const top = IY - 65; const y0 = y(280) + r; nd([x, y(280)], NM > 2 ? 64 : 70, Object.assign(mO(i), { fs: 12.5, ss: 7.5, is: 16 }));
        if (x >= 320 && x <= 480) ed(this._L([x, y0], [x, top]), d.ms[i], C.sol); else { const tx = x < 400 ? 325 : 475; const yb = Math.round((y0 + top) / 2); ed('M' + x + ' ' + y0 + 'L' + x + ' ' + yb + 'L' + tx + ' ' + yb + 'L' + tx + ' ' + top, d.ms[i], C.sol); } });
      if (bc.entity || bc.soc_entity) { nd([400, y(780)], 82, Object.assign(bO(), { fs: 12.5, ss: 7.5, is: 14 })); bE([400, IY + 65], [400, y(739)]); }
      invB(400, IY, 170, 130);
      ed(this._L([485, IY], [BX[0], IY]), d.out, C.axp, { sw: 3, dw: 5 });
      [0, 1, 2].forEach((i) => ed(this._L([BX[i], y(170)], [BX[i], ZY[2] + 12]), d.outPh[i], PC[i], { sw: 3, dw: 3 }));
      nodes.push(`<div class="t3l" style="left:${(620 / W * 100).toFixed(3)}%;top:${(y(140) / H * 100).toFixed(3)}%;width:${(200 / W * 100).toFixed(3)}%;text-align:center"><span class="mono" style="color:#ff8a5c">${this._t('BARRA L1 · L2 · L3')}</span></div>`);
      const rows2 = (z, sx, sy, x0, s, dx) => {
        const its = zl(z); if (!its.length) return;
        if (its.length <= 4) { const xs = its.map((q, k) => x0 + k * dx); const by = sy - s / 2 - 14; AN[z] = { x: xs[xs.length - 1], y: by }; ed('M' + sx + ' ' + sy + 'C' + (sx + 25) + ' ' + sy + ' ' + (sx + 25) + ' ' + by + ' ' + (sx + 50) + ' ' + by + 'L' + xs[xs.length - 1] + ' ' + by, ZW(z), C.ind); its.forEach((q, k) => { ed(this._L([xs[k], by], [xs[k], sy - s / 2]), d.zones[z].loads[k].w, C.ind); tile(xs[k], sy, s, z, k); }); return; }
        const r0 = its.slice(0, 4); const r1 = its.slice(4); const dy = s / 2 + 14; const xl = x0 + (Math.max(r0.length, r1.length) - 1) * dx; AN[z] = { x: xl, y: sy };
        ed('M' + sx + ' ' + sy + 'L' + (x0 - 40) + ' ' + sy + 'L' + xl + ' ' + sy, ZW(z), C.ind);
        r0.forEach((q, k) => { const xx = x0 + k * dx; ed(this._L([xx, sy], [xx, sy - dy + s / 2]), d.zones[z].loads[k].w, C.ind); tile(xx, sy - dy, s, z, k); });
        r1.forEach((q, k) => { const xx = x0 + k * dx; ed(this._L([xx, sy], [xx, sy + dy - s / 2]), d.zones[z].loads[k + 4].w, C.ind); tile(xx, sy + dy, s, z, k + 4); });
      };
      [0, 1, 2].forEach((i) => { ed(this._L([BX[i], ZY[i]], [ZX - 55, ZY[i]]), ZT(i), PC[i], { sw: 3, dw: 5 }); nd([ZX, ZY[i]], 110, zO(i)); rows2(i, 875, ZY[i], 975, 76, 86); });
      if (T.show) {
        /* ogni fase parte dal canale delle utenze della sua zona, scende a destra e entra dall'alto nell'uscita trifase (senza incroci) */
        [0, 1, 2].forEach((k) => { const a = AN[k] || { x: ZX + 55, y: ZY[k] }; const ty = [724, 712, 700][k]; const xn = ZX + [16, 0, -16][k]; ed('M' + a.x + ' ' + a.y + 'L' + LX[k] + ' ' + a.y + 'L' + LX[k] + ' ' + ty + 'L' + xn + ' ' + ty + 'L' + xn + ' ' + (OY - Math.sqrt(3600 - (xn - ZX) ** 2)).toFixed(1), x3(k), PC[k], { sw: 2.4, dw: 3.5 }); });
        nd([ZX, OY], 120, tN());
        for (let r = 0; r < R3; r++) { const its = L3.filter((q, k) => Math.floor(k / 2) === r); const top = OY - 46 + r * 120; const xs = its.map((q, k) => 1012 + k * 195); const by = top - 14; const tx = 1012 - 90 - 22; ed('M880 ' + OY + 'L' + tx + ' ' + OY + 'L' + tx + ' ' + by + 'L' + xs[xs.length - 1] + ' ' + by, its.reduce((a, q) => a + q.w, 0), C.ind); its.forEach((q, k) => { ed(this._L([xs[k], by], [xs[k], top]), q.w, C.ind); card(xs[k], top, 180, q, false); }); }
      }
    } else {
      /* M1 · elenco verticale: catena compatta in alto, dorsale a sinistra verso le tre zone e l'uscita trifase */
      const s = 58; const tr = (k) => Math.max(1, Math.ceil(zl(k).length / 3)); const RY = []; let pb = 280;
      [0, 1, 2].forEach((k) => { const hf = (tr(k) - 1) * 36; const zy = pb + 24 + Math.max(hf + 43, 38); RY.push(zy); pb = zy + Math.max(hf + 29, 104); });
      const Y3 = pb + 104; const LXm = [350, 340, 330]; W = 360; H = T.show ? Y3 + Math.max(100, n3 * 56) + 30 : pb + 20; mkNodes();
      nd([60, 80], 70, Object.assign(gO(), { labTop: true }));
      const ms = 48; const mx = (j) => (NM <= 2 ? [180, 270][j] : 130 + (j + 0.5) * 210 / NM); sm.forEach((m, j) => nd([mx(j), 62], ms, Object.assign(mO(j), NM > 2 ? { fs: 9 } : { fs: 10.5 }, { ss: 7, is: 12 })));
      invB(170, 205, 150, 96);
      if (bc.entity || bc.soc_entity) { nd([305, 205], 56, Object.assign(bO(), { fs: 11, ss: 8, is: 12 })); bE([245, 205], [277, 205]); }
      ed('M60 115L60 205L95 205', Math.abs(d.g), C.rete); if (d.g < -5) E[E.length - 1] = this._eo('M95 205L60 205L60 115', -d.g, C.rete);
      sm.forEach((m, j) => { const tx = NM <= 2 ? [150, 200][j] : 170 + (j - (NM - 1) / 2) * 30; const yb = 100 + j * 10; ed('M' + mx(j) + ' ' + (62 + ms / 2) + 'L' + mx(j) + ' ' + yb + 'L' + tx + ' ' + yb + 'L' + tx + ' 157', d.ms[j], C.sol); });
      ed('M170 253L170 280L16 280L16 ' + RY[2], d.out, C.axp, { sw: 3, dw: 5 });
      [0, 1, 2].forEach((i) => {
        const zy = RY[i]; ed(this._L([16, zy], [30, zy]), ZT(i), PC[i], { sw: 3, dw: 5 }); nd([68, zy], 76, Object.assign(zO(i), { fs: 11, ss: 7, is: 15, unPos: 'ul' }));
        const its = zl(i); if (!its.length) { AN[i] = { p: 'M106 ' + zy + 'L126 ' + zy, y: zy }; return; } const R = tr(i); const y0 = zy - (R - 1) * 36;
        ed('M106 ' + zy + 'L126 ' + zy, ZW(i), C.ind); if (R > 1) ed(this._L([126, y0 - s / 2 - 8], [126, y0 + (R - 1) * 72 - s / 2 - 8]), ZW(i), C.ind);
        for (let r = 0; r < R; r++) { const row = its.slice(r * 3, r * 3 + 3); const ty = y0 + r * 72; const by = ty - s / 2 - 8; const xs = row.map((q, k) => 160 + k * 64); if (r === 0) ed(this._L([126, zy], [126, by]), ZW(i), C.ind); ed(this._L([126, by], [xs[xs.length - 1], by]), row.reduce((a, q, k) => a + d.zones[i].loads[r * 3 + k].w, 0), C.ind); row.forEach((q, k) => { ed(this._L([xs[k], by], [xs[k], ty - s / 2]), d.zones[i].loads[r * 3 + k].w, C.ind); tile(xs[k], ty, s, i, r * 3 + k); }); if (r === R - 1) AN[i] = { p: 'M126 ' + by + 'L126 ' + (ty + s / 2 + 10), y: ty + s / 2 + 10 }; }
      });
      if (T.show) {
        /* le fasi partono dal fondo del canale delle utenze di ogni zona, scendono sul bordo destro e entrano dall'alto nell'uscita trifase */
        [0, 1, 2].forEach((k) => { const a = AN[k]; const ty = Y3 - [60, 70, 80][k]; const xn = 68 + [16, 0, -16][k]; ed(a.p + 'L' + LXm[k] + ' ' + a.y + 'L' + LXm[k] + ' ' + ty + 'L' + xn + ' ' + ty + 'L' + xn + ' ' + (Y3 - Math.sqrt(1600 - (xn - 68) ** 2)).toFixed(1), x3(k), PC[k], { sw: 2.4, dw: 3.5 }); });
        nd([68, Y3], 80, Object.assign(tN(), { fs: 11, ss: 7, is: 15 }));
        if (n3) { const ys = L3.map((q, k) => Y3 - 20 + k * 56); const tx = 118; ed('M108 ' + Y3 + 'L' + tx + ' ' + Y3, T.sumL, C.ind); ed(this._L([tx, Math.min(Y3, ys[0])], [tx, ys[ys.length - 1]]), T.sumL, C.ind); L3.forEach((q, k) => { ed(this._L([tx, ys[k]], [128, ys[k]]), q.w, C.ind); card(240, ys[k], 222, q, true); }); }
      }
    }
    const holes = hc.map((h) => `<circle cx="${h[0]}" cy="${h[1]}" r="${h[2]}" fill="#000"/>`).join('') + hr.map((h) => `<rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="${h.rx}" fill="#000"/>`).join('');
    const body = `<div class="fw ${nar ? 'nr' : ''}" style="aspect-ratio:${W} / ${H};${nar ? 'max-width:420px;margin:0 auto' : ''}"><svg class="flow" viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs><mask id="fvmk" maskUnits="userSpaceOnUse" x="-200" y="-200" width="${W + 400}" height="${H + 400}"><rect x="-200" y="-200" width="${W + 400}" height="${H + 400}" fill="#fff"/>${holes}</mask></defs><g mask="url(#fvmk)">${E.map((e) => this._edge(e.d, e.w, e.col, e.o)).join('')}</g></svg>${nodes.join('')}</div>`;
    const lc = this.shadowRoot.querySelector('.cols .lc'); if (lc) lc.style.display = 'none';
    const cl = this.shadowRoot.querySelector('.cols span'); if (cl) cl.textContent = this._t('INVERTER TRIFASE · 3 ZONE (L1 · L2 · L3) + USCITA TRIFASE');
    this._setFlow(body);
    const bcol = d.b < -5 ? C.red : C.bat;
    const cb = (t, col, kind, key, i) => `<button type="button" class="chip" ${this._dk({ kind, key, i })} aria-label="${fvEsc(this._t('Storico {0}', t))}" style="border-color:${col}66;background:${col}14;color:${col};cursor:pointer">${fvEsc(t)} ›</button>`;
    this._$('chips').innerHTML = cb(this._t('SOLARE') + ' ' + fw(d.pv), C.sol, 'tr', 's') + cb(this._t('RETE') + ' ' + (d.g < -5 ? '↑ ' : '↓ ') + fw(Math.abs(d.g)), C.rete, 'tr', 'g') + cb(this._t('CARICHI') + ' ' + fw(tot), C.ind, 'tp', 'home') + (T.show ? cb(this._t('CARICHI 3F') + ' ' + fw(T.tot), C.ind, 'tp', 'hub') : '')
      + `<span class="chip" style="border-color:${bcol}66;background:${bcol}14;color:${bcol}">${fvEsc(this._t('BATTERIA') + ' ' + (d.soc != null ? this._f(d.soc, 0) + ' %' : '—') + ' · ' + (d.b >= 0 ? '+' : '−') + fw(Math.abs(d.b)))}</span>` + this._etaChip({ b: d.b, soc: d.soc }, c.battery.capacity_kwh, c.battery.min_soc) + this._blChip();
  }
  _trSpec(key) {
    const c = this._config; const C = FV_COL; const p = String(key).split('-'); const t = p[0]; const i = +p[1];
    if (t === 'g') { const pe = [1, 2, 3].map((k) => c.grid['l' + k + '_entity']); const neg = c.grid.import_positive === false; const w = c.grid.entity ? this._pmet(c.grid.entity, { bi: this._biGrid(), neg }) : (pe.every(Boolean) ? { id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents: pe }, unit: this._unit(pe[0]) || 'W', bi: this._biGrid() } : null); return this._mkSpec(c.grid.name || this._t('Rete Enel trifase'), this._t('TRIFASE'), C.rete, [w, this._vmet(c.grid.voltage_entity)]); }
    if (t === 's') { const ents = this._smp().map((x) => x.cfg.entity).filter(Boolean); if (!ents.length) return null; return this._mkSpec(this._t('Solare'), this._t('TOTALE · {0} MPPT', ents.length), C.sol, [{ id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents }, unit: this._unit(ents[0]) || 'W' }]); }
    const Z = this._triZones(); const z = Z[i]; if (!z) return null; const zn = z.name || this._t('Zona {0}', i + 1);
    if (t === 'z') { const ents = z.loads.map((l) => l.entity).filter(Boolean); const w = z.entity ? this._pmet(z.entity) : (ents.length ? { id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents }, unit: this._unit(ents[0]) || 'W' } : null); return this._mkSpec(zn, this._t('FASE L{0}', i + 1), C.casa, [w]); }
    if (t === 'l') { const l = z.loads[+p[2]]; if (!l || !l.entity) return null; const sp = this._mkSpec(this._name(l), zn.toUpperCase() + ' · ' + this._t('FASE L{0}', i + 1), C.ind, [this._pmet(l.entity), ...this._socMets(l)]); if (sp) sp.act = this._actOf(l); return sp; }
    return null;
  }
  /* ---------- multi inverter ---------- */
  _mppts(iv) { return (iv.mppt || []).filter((m) => m && m.entity).slice(0, 4); }
  /* carichi trifase: alimentati dalle 3 fasi (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3). Se ci sono i sensori di fase hanno la precedenza sul totale. */
  _t3Pe(o) { return [o.l1_entity, o.l2_entity, o.l3_entity]; }
  _t3Has3(o) { return this._t3Pe(o).every(Boolean); }
  _t3Data() {
    const c = this._config; const t = c.three_phase || {}; const n = (v) => (v == null ? 0 : v); const none = { show: false, loads: [], ph: [0, 0, 0], tot: 0, md: 'no', sumL: 0 };
    if (!((c.mode === 'multi' && c.inverters.length === 3) || c.mode === 'tri')) return none;
    const loads = (t.loads || []).slice(0, c.mode === 'tri' ? FV_MAX_T3_TRI : FV_MAX_T3).map((l, j) => ({ l, j })).filter((o) => o.l.entity || this._t3Has3(o.l)).map((o) => {
      let ph; let est = false;
      if (this._t3Has3(o.l)) ph = this._t3Pe(o.l).map((e) => Math.max(0, n(this._pw(e)))); else { const w = Math.max(0, n(this._pw(o.l.entity))); ph = [w / 3, w / 3, w / 3]; est = true; }
      return Object.assign(o, { ph, est, w: ph[0] + ph[1] + ph[2] });
    });
    const sumL = loads.reduce((a, x) => a + x.w, 0); const lp = [0, 1, 2].map((i) => loads.reduce((a, x) => a + x.ph[i], 0)); let md = 'no'; let ph = lp;
    if (this._t3Has3(t)) { md = 'ph'; ph = this._t3Pe(t).map((e) => n(this._pw(e))); } else if (t.entity) { md = 'tot'; const tt = n(this._pw(t.entity)); ph = lp.map((v) => v + (tt - sumL) / 3); }
    const tot = ph[0] + ph[1] + ph[2];
    return { show: loads.length > 0 || md !== 'no', loads, ph, tot, md, sumL };
  }

  _multiData() {
    const c = this._config; const n = (v) => (v == null ? 0 : v);
    const inv = c.inverters.map((iv) => {
      const ph = iv.phase || {}; const bc = iv.battery || {};
      let pw = n(this._pw(ph.entity)); if (ph.import_positive === false) pw = -pw;
      const ms = this._mppts(iv).map((m) => ({ w: Math.max(0, n(this._pw(m.entity))) })); const p = ms.reduce((a, x) => a + x.w, 0);
      let bw = n(this._pw(bc.entity)); if (bc.charging_positive === false) bw = -bw;
      const hw = iv.home && iv.home.entity ? this._pw(iv.home.entity) : null; const os = iv.output && iv.output.entity ? this._pw(iv.output.entity) : null;
      /* uscita UPS (backup): sensore dell'uscita, oppure somma delle sue utenze; la differenza con le utenze sono i carichi non monitorati dell'UPS */
      const u = this._upsOf(iv); const uls = u ? u.loads.map((l) => ({ w: Math.max(0, n(this._pw(l.entity))) })) : []; const usum = uls.reduce((a, x) => a + x.w, 0);
      const us = u && u.entity ? this._pw(u.entity) : null; const upw = u ? (us != null ? Math.max(0, us) : usum) : 0;
      /* io = quello che mostra il riquadro dell'inverter (sensore di uscita o calcolo dai flussi: LOAD + UPS); out = il ramo LOAD (sensore casa, che misura anche la quota dei carichi trifase, oppure uscita meno UPS) */
      const io = os != null ? os : Math.max(0, p + pw - bw); const out = hw != null ? Math.max(0, hw) : Math.max(0, io - upw);
      return { pw, ms, p, bw, hw, io, soc: this._raw(bc.soc_entity), bon: !!(bc.entity || bc.soc_entity), out, inn: p + Math.max(0, pw) + Math.max(0, -bw), loads: (iv.loads || []).map((l) => ({ w: Math.max(0, n(this._pw(l.entity))) })), v: this._raw(ph.voltage_entity), vu: this._unit(ph.voltage_entity) || 'V',
        uon: !!u, upw, uls, uun: Math.max(0, upw - usum) };
    });
    const sumPh = inv.reduce((a, x) => a + x.pw, 0);
    let tot = sumPh; if (c.grid.entity) { tot = n(this._pw(c.grid.entity)); if (c.grid.import_positive === false) tot = -tot; }
    const bl = inv.filter((x) => x.bon); const socs = bl.map((x) => x.soc).filter((x) => x != null);
    const t3 = this._t3Data();
    const ups = inv.reduce((a, x) => a + x.upw, 0);
    return { inv, tot, sumPh, t3, ups, pv: inv.reduce((a, x) => a + x.p, 0), home: inv.reduce((a, x) => a + x.out + x.upw, 0), net: bl.reduce((a, x) => a + x.bw, 0), soc: socs.length ? socs.reduce((a, x) => a + x, 0) / socs.length : null, nb: bl.length };
  }
  /* uscita UPS abilitata (multi: per inverter; singolo: c.ups) con le sue utenze */
  _upsOf(o) { const u = o && o.ups; if (!u || !u.enabled) return null; return { name: u.name || '', entity: u.entity || '', energy_entity: u.energy_entity || '', loads: (Array.isArray(u.loads) ? u.loads : []).filter((l) => l && typeof l === 'object') }; }
  /* quota % di un'utenza UPS: sulla sola linea UPS dell'inverter, su tutte le uscite UPS o sul totale dell'impianto */
  _pctB(sel, own, all, inv, tot) { return Math.max(1, sel === 'all' ? all : sel === 'inv' ? inv : sel === 'total' ? tot : own); }
  /* riga di un elenco (schermo stretto con l'uscita UPS): icona, nome, potenza e barretta della quota */
  _rowHtml(o, W, H) {
    const on = o.w > 5; const col = o.col;
    const rh = o.rh || 30; const pos = `left:${(o.x / W * 100).toFixed(3)}%;top:${(o.y / H * 100).toFixed(3)}%;width:${(o.rw / W * 100).toFixed(3)}%;height:${(rh / H * 100).toFixed(3)}%`;
    if (o.un) return `<div class="lrw un" role="img" aria-label="${fvEsc(this._t('Carichi non monitorati {0}', this._fw(o.w)))}" style="${pos};border-color:${on ? 'rgba(255,111,181,.6)' : 'rgba(255,255,255,.18)'};opacity:${on ? 1 : .6}"><span class="n">${fvEsc(this._t('Non monitorati · {0} %', o.pct))}</span><span class="w">${fvEsc(this._fw(o.w))}</span><span class="lb" style="width:${fvClamp(o.pct, 0, 100)}%;background:#ff6fb5;box-shadow:0 0 6px #ff6fb5"></span></div>`;
    const nm = this._name(o.l);
    return `<button type="button" class="lrw" ${this._dk(o.dk)} title="${fvEsc(nm)}" aria-label="${fvEsc(this._t('Storico {0}', nm))}" style="${pos};border-color:${on ? col : 'rgba(255,255,255,.18)'};background:linear-gradient(90deg,${o.tb},rgba(8,12,20,.97) 65%);box-shadow:${on ? '0 0 10px ' + col + '33' : 'none'};opacity:${on ? 1 : .6}">${fvIcon(o.l.icon || 'bolt', col, 12, 1.9)}<span class="n" style="color:${on ? 'rgba(255,255,255,.88)' : 'rgba(255,255,255,.55)'}">${fvEsc(nm)}</span><span class="w" style="color:${on ? '#fff' : 'rgba(255,255,255,.55)'}">${fvEsc(this._fw(o.w))}</span><span class="lb" style="width:${fvClamp(o.pct, 0, 100)}%;background:${col};box-shadow:0 0 6px ${col}"></span>${this._wr('loads', [o.l.entity]) ? this._wrHtml('bl') : ''}</button>`
      + (o.sub ? this._sbHtml(o.sub, (o.x + o.rw) / W * 100, (o.y - rh / 2) / H * 100, 18, nm, col) : '');
  }
  _renderMulti() {
    const c = this._config; const nar = this._narrow; const C = FV_COL; const d = this._multiData(); const invs = c.inverters; const N = invs.length;
    const sq = nar ? 72 : 76; const XS = nar ? [53, 135, 217, 299] : [886, 972, 1058, 1144]; const TX = 346; const CH = 837; const IX = nar ? 186 : 455;
    /* altezza del blocco utenze: righe a coppie con un canale animato nel mezzo, ultima riga singola */
    const geom = (nl) => { const R = Math.ceil(nl / 4); const pairs = Math.floor(R / 2); const single = R % 2; return { pairs, single, LH: pairs * (2 * sq + 28) + (single ? sq + 22 : 0) + Math.max(0, pairs + single - 1) * 16 }; };
    const LHmax = Math.max(0, ...invs.map((v, i) => (d.inv[i].uon ? 0 : geom(v.loads.length).LH)));
    const W = nar ? 360 : 1300; let cy; let H;
    const T3 = d.t3; const n3 = T3.loads.length; let YS = 0; const RS = 38;
    /* schermo stretto: ogni inverter ha la sua fascia; con l'uscita UPS la fascia è alta quanto i due elenchi (casa e UPS) */
    const HB = invs.map((v, i) => (d.inv[i].uon ? 145 + 190 + Math.max(v.loads.length + 1, d.inv[i].uls.length + 1) * RS + 20 : 324 + LHmax));
    if (nar) { cy = invs.map((_, g) => 150 + HB.slice(0, g).reduce((a, x) => a + x, 0) + 145); H = 150 + HB.reduce((a, x) => a + x, 0) + 10; YS = H + 6; if (T3.show) H = Math.max(YS + 54 + Math.ceil(n3 / 2) * 82, YS + 175); } else { cy = invs.map((_, g) => 200 + g * 390); H = cy[N - 1] + 200; YS = H; if (T3.show) H += 290 + Math.max(0, Math.ceil(n3 / 3) - 1) * 160; }
    const cm = N === 1 ? cy[0] : (cy[0] + cy[N - 1]) / 2;
    const E = []; const nodes = []; const hc = []; const hr = []; const JY = [];
    const ed = (dd, w, col, o) => this._eo(dd, w, col, o);
    const eb = (a, b, w, col, o) => E.push(w >= 0 ? ed(this._L(a, b), w, col, o) : ed(this._L(b, a), -w, col, o));
    const nd = (p, s, o) => { nodes.push(this._nodeHtml(p, W, H, s, o)); hc.push([p[0], p[1], s / 2 + 2]); };
    const totW = d.tot; const allU = d.ups;
    /* ramo LOAD di ogni inverter = casa + la sua quota dei carichi trifase (i carichi trifase sono alimentati dalle utenze LOAD) */
    const PS = fvPct(c); const LD = d.inv.map((v) => v.out); const allL = LD.reduce((a, x) => a + x, 0); const AN = []; let MXR = 0;
    nd(nar ? [88, 70] : [85, cm], nar ? 72 : 110, { col: C.rete, ic: 'rete', val: (totW < -5 ? '−' : '') + this._fw(Math.abs(totW)), sub: N === 3 ? this._t('TRIFASE') : this._t('RETE'), lab: c.grid.name || this._t('Rete Enel'), active: Math.abs(totW) > 5, eco: this._ecoTxt(), wr: this._wr('rete', invs.map((v) => v.phase && v.phase.entity)), fs: nar ? 14 : 18, ss: nar ? 8 : 9.5, is: nar ? 18 : 22, src: { kind: 'mx', key: 'r' } });
    if (nar) {
      /* dorsale a sinistra che alimenta le fasi */
      eb([52, 70], [5, 70], d.sumPh, C.rete); eb([5, 70], [5, cy[0]], d.sumPh, C.rete);
      for (let i = 0; i < N - 1; i++) eb([5, cy[i]], [5, cy[i + 1]], d.inv.slice(i + 1).reduce((a, x) => a + x.pw, 0), C.rete);
    }
    const lpct = (w, v, i) => Math.round(w / this._pctB(PS.l, LD[i], allL, LD[i] + v.upw, d.home) * 100);
    const upct = (w, v, i) => Math.round(w / this._pctB(PS.u, v.upw, allU, v.upw + LD[i], d.home) * 100);
    const unL = (w, i) => Math.round(w / this._pctB(PS.nl, LD[i], allL, LD[i] + d.inv[i].upw, d.home) * 100);
    const unU = (w, i) => Math.round(w / this._pctB(PS.nu, d.inv[i].upw, allU, d.inv[i].upw + LD[i], d.home) * 100);
    d.inv.forEach((v, i) => {
      const iv = invs[i]; const c0 = cy[i]; const ph = iv.phase || {}; const ivn = (iv.name || this._t('INVERTER {0}', i + 1)).toUpperCase(); const UP = v.uon; const u = this._upsOf(iv) || {};
      nd(nar ? [88, c0] : [250, c0], nar ? 52 : 96, { col: C.rete, ic: 'rete', val: this._fw(v.pw), sub: v.v != null ? this._f(v.v, 1) + ' ' + v.vu : '', lab: ph.name || this._t('Fase L{0}', i + 1), active: Math.abs(v.pw) > 5, wr: this._wr('rete', [ph.entity, ph.voltage_entity]), fs: nar ? 11 : 16, ss: nar ? 7.5 : 9.5, is: nar ? 14 : 20, src: { kind: 'mx', key: 'f-' + i } });
      if (nar) { eb([5, c0], [62, c0], v.pw, C.rete); eb([114, c0], [138, c0], v.pw, C.rete); }
      else { E.push(v.pw >= 0 ? ed(this._S([140, cm], [202, c0]), v.pw, C.rete) : ed(this._S([202, c0], [140, cm]), -v.pw, C.rete)); eb([298, c0], [379, c0], v.pw, C.rete); }
      /* MPPT sopra l'inverter, centrati; linee dritte e, se serve, con angoli a 90 gradi */
      const ms = this._mppts(iv); const nM = ms.length; const msz = nar ? (nM >= 4 ? 44 : nM === 3 ? 48 : 50) : 64; const my = c0 - (nar ? 95 : 125);
      const mgp = nar ? (nM >= 4 ? 46 : nM === 3 ? 54 : 60) : 90;
      /* schermo stretto senza UPS: con 3-4 MPPT il gruppo resta un po' a sinistra per non toccare il triangolo dei non monitorati */
      const mcx = nar && !UP && nM >= 3 ? (nM >= 4 ? 174 : 176) : IX; const PX = v.ms.map((m, j) => (nM === 1 ? IX : nM === 2 ? (j ? IX + (nar ? 30 : 45) : IX - (nar ? 30 : 45)) : mcx + (j - (nM - 1) / 2) * mgp));
      /* ingressi sul lato alto dell'inverter: dritti quando possibile, altrimenti il punto più vicino, sempre distanziati */
      const TXs = []; PX.forEach((x, j) => { let t = Math.max(IX - 38, Math.min(IX + 38, x)); if (j && t < TXs[j - 1] + 14) t = TXs[j - 1] + 14; TXs.push(t); });
      v.ms.forEach((m, j) => {
        const px = PX[j]; const rg = this._mring(m.w, this._wp(ms[j]));
        nd([px, my], msz, { col: C.sol, ic: 'sol', val: this._fw(m.w), sub: rg ? rg.pc + ' %' : '', rg, lab: ms[j].name || 'MPPT ' + (j + 1), labTop: true, active: m.w > 5, wr: this._wr('mppt', [ms[j].entity, ms[j].voltage_entity, ms[j].current_entity]), fs: nar ? (nM >= 4 ? 9.5 : 11) : 12.5, ss: nar ? 7 : 8, is: nar ? (nM >= 4 ? 12 : 14) : 16, src: { kind: 'mx', key: 'm-' + i + '-' + j } });
        const y1 = my + msz / 2; const y2 = c0 - (nar ? 40 : 61);
        if (nar) { const tx = TXs[j]; const ym = c0 - 56; E.push(ed(tx === px ? this._L([px, y1], [px, y2]) : 'M' + px + ' ' + y1 + 'L' + px + ' ' + ym + 'L' + tx + ' ' + ym + 'L' + tx + ' ' + y2, m.w, C.sol)); }
        else { const tx = nM <= 2 ? px : IX + (px - IX) * .45; const ym = (y1 + y2) / 2; E.push(ed(tx === px ? this._L([px, y1], [px, y2]) : 'M' + px + ' ' + y1 + 'C' + px + ' ' + ym + ' ' + tx + ' ' + ym + ' ' + tx + ' ' + y2, m.w, C.sol)); }
      });
      if (v.bon) {
        const bs = nar ? 62 : 72; const bcol = v.bw < 0 ? C.red : C.bat; const bnm = (iv.battery && iv.battery.name) || this._t('Batteria {0}', i + 1);
        /* schermo stretto con l'uscita UPS: la batteria va a destra dell'inverter */
        const bp = nar && UP ? [300, c0] : [IX, c0 + (nar ? 98 : 135)];
        nd(bp, bs, { col: bcol, ic: 'bat', val: v.soc != null ? this._f(v.soc, 0) + ' %' : '—', sub: (v.bw >= 0 ? '+' : '−') + this._fw(Math.abs(v.bw)), lab: bnm, active: true, wr: this._wr('battery', [iv.battery && iv.battery.entity, iv.battery && iv.battery.soc_entity]), fs: nar ? 12 : 13.5, ss: nar ? 9 : 10.5, is: nar ? 12 : 14,
          split: { top: { kind: 'mx', key: 'b-' + i, met: 's' }, topLab: this._t('{0} carica', bnm), bot: { kind: 'mx', key: 'b-' + i, met: 'w' }, botLab: this._t('{0} potenza', bnm) } });
        const a = nar && UP ? [IX + 48, c0] : [IX, c0 + (nar ? 40 : 61)]; const b = nar && UP ? [bp[0] - bs / 2, c0] : [IX, bp[1] - bs / 2];
        E.push(v.bw >= 0 ? ed(this._L(a, b), v.bw, C.bat) : ed(this._L(b, a), -v.bw, C.red));
      }
      nodes.push(this._invHtml([IX, c0], W, H, nar ? 96 : 150, nar ? 77 : 120, { name: ivn, out: this._fw(v.io), inn: this._fw(v.inn), ax: ['controls', 'switches', 'readings'].some((k) => iv.axpert[k].some((x) => x && x.entity)) ? i : null }));
      hr.push(nar ? { x: IX - 49, y: c0 - 40, w: 98, h: 80, rx: 18 } : { x: IX - 76, y: c0 - 61, w: 152, h: 122, rx: 20 });
      const hm = iv.home || {}; const zone = v.out; const upw = v.upw; const LDi = LD[i]; const x3 = T3.show ? Math.max(0, T3.ph[i]) : 0;
      const casaO = (s) => ({ col: C.casa, ic: 'casa', val: this._fw(LDi), sub: UP ? this._t('LOAD · INV. {0}', i + 1) : ivn, lab: hm.name || this._t('Casa {0}', i + 1), active: true, wr: this._wr('loads', [hm.entity]), src: hm.entity ? { kind: 'mx', key: 'c-' + i } : null, ...s });
      const upsO = (s) => ({ col: C.ups, ic: 'ups', val: this._fw(upw), sub: this._t('UPS · INV. {0}', i + 1), lab: u.name || this._t('UPS {0}', i + 1), active: upw > 5, wr: this._wr('loads', [u.entity]), src: { kind: 'mx', key: 'u-' + i }, ...s });
      const lsum = v.loads.reduce((x, l) => x + l.w, 0);
      if (!UP) {
        nd(nar ? [296, c0] : [720, c0], nar ? 56 : 110, casaO({ wp: nar ? 'tl' : 'tr', fs: nar ? 12 : 17, ss: nar ? 7 : 9, is: nar ? 16 : 22 }));
        E.push(ed(this._L([IX + (nar ? 48 : 76), c0], [nar ? 268 : 665, c0]), LDi, C.casa, { sw: 3, dw: 5 }));
        if ((iv.loads || []).length) {
          const un = Math.max(0, zone - lsum - x3); const hx = nar ? 296 : 720; const hy = c0 - (nar ? 76 : 118); const hs = nar ? 58 : 86; const tip = hy + hs * 0.43;
          E.push(ed(this._L([hx, c0 - (nar ? 28 : 55)], [hx, tip]), un, '#ff6fb5', { sw: 3, dw: 5 }));
          nodes.push(this._unHtml([hx, hy], W, H, hs, { val: this._fw(un), pct: unL(un, i) + ' %', on: un > 5, fs: nar ? 10 : 13, ps: nar ? 8 : 10, ls: nar ? 8 : 11.5, gr: nar ? 6 : 10 }));
        }
        JY[i] = c0;
      } else if (nar) {
        /* uscita UPS (schermo stretto): Casa (LOAD) e UPS sotto l'inverter, utenze in elenco */
        const CY = c0 + 128; const CXc = 110; const CXu = 272; const TY = c0 + 72;
        nd([CXc, CY], 56, casaO({ fs: 12, ss: 6.5, is: 15, labPos: 'l', wp: 'tl' }));
        nd([CXu, CY], 56, upsO({ fs: 12, ss: 6.5, is: 15, labPos: 'r', wp: 'tr' }));
        E.push(ed('M' + IX + ' ' + (c0 + 40) + 'L' + IX + ' ' + TY, LDi + upw, C.casa, { sw: 3, dw: 5 }), ed('M' + IX + ' ' + TY + 'L' + CXc + ' ' + TY + 'L' + CXc + ' ' + (CY - 28), LDi, C.casa, { sw: 3, dw: 5 }), ed('M' + IX + ' ' + TY + 'L' + CXu + ' ' + TY + 'L' + CXu + ' ' + (CY - 28), upw, C.ups, { sw: 3, dw: 5 }));
        const RY0 = c0 + 190; const RW = 128;
        const list = (items, cx, sx, col, tb, base, mkRow, unw, unPc) => {
          const yl = RY0 + items.length * RS;
          E.push(ed('M' + cx + ' ' + (CY + 28) + 'L' + cx + ' ' + (RY0 - 24) + 'L' + sx + ' ' + (RY0 - 24) + 'L' + sx + ' ' + yl, base, col, { sw: 2, dw: 3.6 }));
          items.forEach((o, k) => { const y = RY0 + k * RS; E.push(ed(this._L([sx, y], [sx + 6, y]), o.w, col)); nodes.push(this._rowHtml(Object.assign({ x: sx + 6, y, rw: RW, col, tb }, mkRow(o, k)), W, H)); hr.push({ x: sx + 6, y: y - 15, w: RW, h: 30, rx: 10 }); });
          E.push(ed(this._L([sx, yl], [sx + 6, yl]), unw, '#ff6fb5')); nodes.push(this._rowHtml({ un: true, x: sx + 6, y: yl, rw: RW, w: unw, pct: unPc(unw) }, W, H)); hr.push({ x: sx + 6, y: yl - 15, w: RW, h: 30, rx: 10 });
        };
        list((iv.loads || []).map((l, k) => ({ l, k, w: v.loads[k].w })), CXc, 56, C.ind, 'rgba(178,140,255,.12)', LDi, (o) => ({ l: o.l, w: o.w, pct: lpct(o.w, v, i), dk: { kind: 'mx', key: 'l-' + i + '-' + o.k }, sub: this._subs(o.l).length ? 'm-' + i + '-' + o.k : '' }), Math.max(0, zone - lsum - x3), (w) => unL(w, i));
        /* la linea verso i carichi trifase prosegue la dorsale delle utenze LOAD sotto l'ultima riga */
        { const yl = RY0 + (iv.loads || []).length * RS; AN[i] = { p: 'M56 ' + yl + 'L56 ' + (yl + 22), y: yl + 22 }; }
        list(u.loads.map((l, k) => ({ l, k, w: v.uls[k].w })), CXu, 208, C.ups, 'rgba(51,224,200,.11)', upw, (o) => ({ l: o.l, w: o.w, pct: upct(o.w, v, i), dk: { kind: 'mx', key: 'ul-' + i + '-' + o.k }, sub: this._subs(o.l).length ? 'u-' + i + '-' + o.k : '' }), v.uun, (w) => unU(w, i));
        JY[i] = c0 + 56;
      } else {
        /* uscita UPS (schermo largo): Casa in alto e UPS in basso nella stessa fascia, utenze più piccole */
        const CY = c0 - 74; const UY = c0 + 74; const CR = 80; const UX = 690; const BXi = [560, 582, 604][i];
        nd([UX, CY], CR, casaO({ fs: 15, ss: 7, is: 18 }));
        nd([UX, UY], CR, upsO({ fs: 15, ss: 7, is: 18, labTop: true }));
        E.push(ed(this._S([IX + 76, c0 - 30], [UX - CR / 2, CY]), LDi, C.casa, { sw: 3, dw: 5 }));
        E.push(ed(this._S([IX + 76, c0 + 30], [UX - CR / 2, UY]), upw, C.ups, { sw: 3, dw: 5 }));
        if ((iv.loads || []).length) { const un = Math.max(0, zone - lsum - x3); E.push(ed(this._L([UX, CY - CR / 2], [UX, CY - CR / 2 - 8]), un, '#ff6fb5', { sw: 3, dw: 5 })); nodes.push(this._unHtml([UX, CY - CR / 2 - 8 - 23.4], W, H, 52, { val: this._fw(un), pct: unL(un, i) + ' %', on: un > 5, fs: 10.5, ps: 8.5, ls: 9.5, gr: 8 })); }
        if (u.loads.length) { const uu = v.uun; E.push(ed(this._L([UX, UY + CR / 2], [UX, UY + CR / 2 + 8]), uu, '#ff6fb5', { sw: 3, dw: 5 })); nodes.push(this._unHtml([UX, UY + CR / 2 + 8 + 27], W, H, 60, { inv: true, val: this._fw(uu), pct: unU(uu, i) + ' %', on: uu > 5, fs: 10.5, ps: 8.5, ls: 9.5, gr: 8 })); }
        /* utenze compatte, fino a 6 per riga, a gruppi: casa sopra, UPS sotto */
        const grp = (items, g0, cx, r, cy0, col, mkT, an) => {
          const n = items.length; if (!n) return; const nc = n <= 12 ? Math.min(6, Math.max(1, n)) : Math.ceil(n / 2); const step = Math.min(66, 452 / nc); const s = Math.min(56, step - 8); const xs = Array.from({ length: nc }, (_, j) => 826 + j * step); const CHx = 786;
          const R = Math.ceil(n / nc); const pairs = Math.floor(R / 2); const single = R % 2; const Ht = pairs * (2 * s + 28) + (single ? s + 22 : 0) + Math.max(0, pairs + single - 1) * 16;
          let y = cy0 - Ht / 2; const rows = []; const chans = [];
          for (let q = 0; q < pairs + single; q++) {
            if (q < pairs) { const chy = y + s + 14; rows[2 * q] = { yc: y + s / 2, chy, st: 1 }; rows[2 * q + 1] = { yc: y + s + 28 + s / 2, chy, st: -1 }; chans.push(chy); y += 2 * s + 28 + 16; }
            else { const chy = y + 8; rows[2 * q] = { yc: y + 22 + s / 2, chy, st: -1 }; chans.push(chy); y += s + 22 + 16; }
          }
          const pos = (j) => ({ rw: rows[Math.floor(j / nc)], x: xs[j % nc] });
          chans.forEach((chy, ci) => {
            const its = items.map((o, j) => ({ o, j })).filter((q) => pos(q.j).rw.chy === chy); const sw = its.reduce((a, q) => a + q.o.w, 0); const xe = Math.max(...its.map((q) => pos(q.j).x)); const on = its.filter((q) => q.o.w > 5); const xa = on.length ? Math.max(...on.map((q) => pos(q.j).x)) : xe; const dy = Math.round((ci - (chans.length - 1) / 2) * 12);
            /* il primo canale delle utenze LOAD porta anche la quota trifase e prosegue fino all'ultima utenza */
            const q3 = an && ci === 0 ? an.w : 0; if (an && ci === 0) AN[an.i] = { x: xe, y: chy };
            E.push(ed(this._S([+(cx + Math.sqrt(r * r - dy * dy)).toFixed(1), g0 + dy], [CHx, chy]), sw + q3, col), ed(this._L([CHx, chy], [xe, chy]), 0, col), ed(this._L([CHx, chy], [q3 ? xe : xa, chy]), sw + q3, col));
            its.forEach((q) => { const pp = pos(q.j); E.push(ed(this._L([pp.x, chy], [pp.x, pp.rw.st === 1 ? pp.rw.yc + s / 2 : pp.rw.yc - s / 2]), q.o.w, col)); });
          });
          items.forEach((o, j) => { const pp = pos(j); const pt = [pp.x, pp.rw.yc]; mkT(o, pt, s); MXR = Math.max(MXR, pt[0] + s / 2); hr.push({ x: pt[0] - s / 2, y: pt[1] - s / 2, w: s, h: s, rx: 12 }); });
        };
        grp((iv.loads || []).map((l, k) => ({ l, k, w: v.loads[k].w })), CY, UX, CR / 2, c0 - 92, C.ind, (o, pt, s) => nodes.push(this._sqHtml(o.l, 'l-' + i + '-' + o.k, pt, W, H, s, o.w, lpct(o.w, v, i), { cp: true })), T3.show ? { i, w: x3 } : null);
        grp(u.loads.map((l, k) => ({ l, k, w: v.uls[k].w })), UY, UX, CR / 2, c0 + 92, C.ups, (o, pt, s) => nodes.push(this._sqHtml(o.l, 'ul-' + i + '-' + o.k, pt, W, H, s, o.w, upct(o.w, v, i), { cp: true, col: C.ups, sub: 'u-' + i + '-' + o.k })));
        JY[i] = c0 - 30;
      }
      /* utenze: quadrati a righe sfalsate, con un canale animato fra due righe e un ramo fino a ogni quadrato */
      if (UP) return;
      const items = (iv.loads || []).map((l, k) => ({ k, l, w: v.loads[k].w })); const gm = geom(items.length); const rows = []; const chans = []; let y = nar ? c0 + 165 : c0 - gm.LH / 2;
      for (let q = 0; q < gm.pairs + gm.single; q++) {
        if (q < gm.pairs) { const chy = y + sq + 14; rows[2 * q] = { yc: y + sq / 2, chy, st: 1 }; rows[2 * q + 1] = { yc: y + sq + 28 + sq / 2, chy, st: -1 }; chans.push(chy); y += 2 * sq + 28 + 16; }
        else { const chy = y + 8; rows[2 * q] = { yc: y + 22 + sq / 2, chy, st: -1 }; chans.push(chy); y += sq + 22 + 16; }
      }
      let rem = items.reduce((a, x) => a + x.w, 0) + x3; let py = null;
      chans.forEach((chy, ci) => {
        const its = items.filter((o) => rows[Math.floor(o.k / 4)].chy === chy); const sw = its.reduce((a, x) => a + x.w, 0);
        const xs = its.map((o) => XS[o.k % 4]); const act = its.filter((o) => o.w > 5).map((o) => XS[o.k % 4]);
        /* la linea animata arriva solo fino all'ultima utenza che assorbe; il resto resta la linea spenta */
        if (nar) {
          const xm = Math.min(...xs); const xa = act.length ? Math.min(...act) : xm;
          E.push(ci === 0 ? ed('M324 ' + c0 + 'L' + TX + ' ' + c0 + 'L' + TX + ' ' + chy, rem, C.ind) : ed(this._L([TX, py], [TX, chy]), rem, C.ind), ed(this._L([TX, chy], [xm, chy]), 0, C.ind), ed(this._L([TX, chy], [xa, chy]), sw, C.ind));
        } else {
          const dy = Math.round((ci - (chans.length - 1) / 2) * 14); const xe = Math.max(...xs); const xa = act.length ? Math.max(...act) : xe;
          const q3 = ci === 0 ? x3 : 0; if (ci === 0) AN[i] = { x: xe, y: chy };
          E.push(ed(this._S([+(720 + Math.sqrt(55 * 55 - dy * dy)).toFixed(1), c0 + dy], [CH, chy]), sw + q3, C.ind), ed(this._L([CH, chy], [xe, chy]), 0, C.ind), ed(this._L([CH, chy], [q3 ? xe : xa, chy]), sw + q3, C.ind));
        }
        its.forEach((o) => { const rw = rows[Math.floor(o.k / 4)]; const x = XS[o.k % 4]; E.push(ed(this._L([x, chy], [x, rw.st === 1 ? rw.yc + sq / 2 : rw.yc - sq / 2]), o.w, C.ind)); });
        rem -= sw; py = chy;
      });
      if (nar) AN[i] = chans.length ? { p: 'M' + TX + ' ' + py + 'L' + TX + ' ' + (Math.max(...rows.map((rw) => rw.yc + sq / 2)) + 12), y: Math.max(...rows.map((rw) => rw.yc + sq / 2)) + 12 } : { p: 'M324 ' + c0 + 'L' + TX + ' ' + c0 + 'L' + TX + ' ' + (c0 + 165), y: c0 + 165 };
      items.forEach((o) => {
        const rw = rows[Math.floor(o.k / 4)]; const p = [XS[o.k % 4], rw.yc];
        nodes.push(this._sqHtml(o.l, 'l-' + i + '-' + o.k, p, W, H, sq, o.w, lpct(o.w, v, i))); MXR = Math.max(MXR, p[0] + sq / 2); hr.push({ x: p[0] - sq / 2, y: p[1] - sq / 2, w: sq, h: sq, rx: 14 });
      });
    });
    if (T3.show) {
      /* carichi trifase: le 3 fasi scendono fino al cerchio "Carichi trifase", che alimenta i carichi (schermo largo: riquadri a destra; stretto: riquadri su 2 colonne) */
      const t3c = c.three_phase || {}; const pct = Math.round(T3.tot / Math.max(1, d.home) * 100) + ' %'; const HR = nar ? 32 : 46;
      /* schermo largo: le 3 linee scendono subito a destra dell'utenza più a destra (casa o UPS) e il cerchio sta sotto di loro */
      const LB = Math.min(Math.round(Math.max(MXR, 775) + 26), W - 38); const LX = [LB + 32, LB + 16, LB]; const HCc = nar ? [34, YS + 92] : [LB + 16, YS + 20]; const t3B = PS.t === 'total' ? d.home : allL;
      for (let i = 0; i < 3; i++) {
        if (nar) { const xe = [22, 34, 46][i]; const ty = (HCc[1] - Math.sqrt(HR * HR - (xe - HCc[0]) ** 2)).toFixed(1); E.push(ed((AN[i] ? AN[i].p + 'L' + xe + ' ' + AN[i].y : 'M' + IX + ' ' + cy[i] + 'L' + xe + ' ' + cy[i]) + 'L' + xe + ' ' + ty, Math.max(0, T3.ph[i]), FV_PC[i], { sw: 2.4, dw: 3.6 })); }
        else { const a = AN[i] || (d.inv[i].uon ? { x: 730, y: cy[i] - 74 } : { x: 775, y: cy[i] }); const ty = (HCc[1] - Math.sqrt(HR * HR - (LX[i] - HCc[0]) ** 2)).toFixed(1); E.push(ed('M' + a.x + ' ' + a.y + 'L' + LX[i] + ' ' + a.y + 'L' + LX[i] + ' ' + ty, Math.max(0, T3.ph[i]), FV_PC[i], { sw: 2.6, dw: 4 })); }
      }
      nd(HCc, HR * 2, { col: C.ind, ic: 'plug', val: this._fw(T3.tot), sub: pct, lab: t3c.name || this._t('Carichi trifase'), active: T3.tot > 5, fs: nar ? 12 : 16, ss: nar ? 8 : 8.5, is: nar ? 15 : 20, src: { kind: 'tp', key: 'hub' } });
      const TR = nar ? 74 : 672;
      if (n3 && nar) E.push(ed(this._L([HCc[0] + HR, HCc[1]], [TR, HCc[1]]), T3.sumL, C.ind, { sw: 2.6, dw: 4 }));
      if (nar) {
        /* riquadri su 2 colonne a destra del cerchio, una linea per riga */
        const CW = 132; const SL = [148, 288]; const T0 = YS + 54; const RP = 82;
        for (let r = 0; r < Math.ceil(n3 / 2); r++) {
          const its = T3.loads.map((x, j) => ({ x, j })).filter((o) => Math.floor(o.j / 2) === r); const by = T0 + r * RP - 11;
          E.push(ed('M' + TR + ' ' + HCc[1] + 'L' + TR + ' ' + by + 'L' + Math.max(...its.map((o) => SL[o.j % 2])) + ' ' + by, its.reduce((a, o) => a + o.x.w, 0), C.ind, { sw: 2.2, dw: 3.4 }));
          its.forEach((o) => { const x0 = SL[o.j % 2]; E.push(ed(this._L([x0, by], [x0, T0 + r * RP]), o.x.w, C.ind, { sw: 2, dw: 3 })); nodes.push(this._t3Html(o.x, [x0, T0 + r * RP + 1], W, H, CW, false, d.home, t3B)); hr.push({ x: x0 - CW / 2, y: T0 + r * RP, w: CW, h: 62, rx: 12 }); });
        }
        nodes.push(this._t3Lab([205, YS + 20], W, H, 290, n3, { short: true }));
      } else {
        /* riquadri a sinistra del cerchio: dal fondo del cerchio una linea scende alla prima fila; le file successive sono servite da una linea a destra dei riquadri */
        /* la linea esce dal lato sinistro del cerchio (sotto c'è il suo nome) e scende alla prima fila */
        const CW = 190; const SL = [560, 765, 970]; const T0 = YS + 160; const RH = 160; const by0 = T0 - 28; const XD = HCc[0] - HR - 24; const XR = Math.max(XD, SL[2] + CW / 2 + 18);
        for (let r = 0; r < Math.ceil(n3 / 3); r++) {
          const its = T3.loads.filter((x, j) => Math.floor(j / 3) === r); const by = T0 + r * RH - 28; const xs = its.map((x, k) => SL[k]); const iw = its.reduce((a, x) => a + x.w, 0); const mn = Math.min(...xs); const mx = Math.max(...xs);
          if (r) E.push(ed('M' + XD + ' ' + by0 + 'L' + XR + ' ' + by0 + 'L' + XR + ' ' + by + 'L' + mn + ' ' + by, iw, C.ind, { sw: 2.6, dw: 4 }));
          else { E.push(ed('M' + (HCc[0] - HR) + ' ' + HCc[1] + 'L' + XD + ' ' + HCc[1] + 'L' + XD + ' ' + by + (mn < XD ? 'L' + mn + ' ' + by : ''), T3.sumL, C.ind, { sw: 2.6, dw: 4 })); if (mx > XD) E.push(ed(this._L([XD, by], [mx, by]), its.filter((x, k) => SL[k] > XD).reduce((a, x) => a + x.w, 0), C.ind, { sw: 2.6, dw: 4 })); }
          its.forEach((x, k) => { E.push(ed(this._L([SL[k], by], [SL[k], T0 + r * RH]), x.w, C.ind, { sw: 2.4, dw: 3.6 })); nodes.push(this._t3Html(x, [SL[k], T0 + r * RH + 1], W, H, CW, false, d.home, t3B)); hr.push({ x: SL[k] - CW / 2, y: T0 + r * RH, w: CW, h: 100, rx: 13 }); });
        }
        nodes.push(this._t3Lab([230, YS + 200], W, H, 320, n3));
      }
    }
    const holes = hc.map((h) => `<circle cx="${h[0]}" cy="${h[1]}" r="${h[2]}" fill="#000"/>`).join('') + hr.map((h) => `<rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="${h.rx}" fill="#000"/>`).join('');
    const body = `<div class="fw ${nar ? 'nr' : ''}" style="aspect-ratio:${W} / ${H};${nar ? 'max-width:420px;margin:0 auto' : ''}"><svg class="flow" viewBox="0 0 ${W} ${H}" aria-hidden="true"><defs><mask id="fvmk" maskUnits="userSpaceOnUse" x="-200" y="-200" width="${W + 400}" height="${H + 400}"><rect x="-200" y="-200" width="${W + 400}" height="${H + 400}" fill="#fff"/>${holes}</mask></defs><g mask="url(#fvmk)">${this._edges(E, nar ? 7 : 10)}</g></svg>${nodes.join('')}</div>`;
    const lc = this.shadowRoot.querySelector('.cols .lc'); if (lc) lc.style.display = 'none';
    const cl = this.shadowRoot.querySelector('.cols span'); if (cl) cl.textContent = (N === 3 ? this._t('RETE TRIFASE') + ' · ' : '') + (N === 1 ? this._t('{0} INVERTER', N) : this._t('{0} INVERTER · {0} CASE CON LE LORO UTENZE', N));
    this._setFlow(body);
    const chip = (t, col) => `<span class="chip" style="border-color:${col}66;background:${col}14;color:${col}">${fvEsc(t)}</span>`;
    const eq = Math.abs(d.net) < 20; const bcol = eq ? '#9fb0c4' : d.net > 0 ? C.bat : C.red; const sg = (w) => (w >= 0 ? '+' : '−') + this._fw(Math.abs(w));
    const bchip = d.nb ? `<button type="button" class="chip" data-act="bpop" aria-label="${this._t('Dettaglio batterie')}" style="border-color:${bcol}66;background:${bcol}14;color:${bcol};cursor:pointer">${fvEsc(this._t('BATTERIE') + ' ' + (d.soc != null ? this._f(d.soc, 0) + ' %' : '—') + ' · ' + sg(d.net))}</button>` : '';
    const sh = !!this._config.shared_battery; const cap = sh ? (Number(invs[0] && invs[0].battery && invs[0].battery.capacity_kwh) || 0) : invs.reduce((a, v) => a + (Number(v.battery && v.battery.capacity_kwh) || 0), 0); const mn = ((sh ? invs.slice(0, 1) : invs).find((v) => v.battery && v.battery.min_soc != null && v.battery.min_soc !== '') || { battery: {} }).battery.min_soc;
    const cb = (t, col, kind, key) => `<button type="button" class="chip" ${this._dk({ kind, key })} aria-label="${fvEsc(this._t('Storico {0}', t))}" style="border-color:${col}66;background:${col}14;color:${col};cursor:pointer">${fvEsc(t)} ›</button>`;
    this._$('chips').innerHTML = cb(this._t('SOLARE') + ' ' + this._fw(d.pv), C.sol, 'mx', 's') + cb(this._t('RETE') + ' ' + (totW < -5 ? '↑ ' : '↓ ') + this._fw(Math.abs(totW)), C.rete, 'mx', 'r') + cb(this._t('CARICHI') + ' ' + this._fw(d.home), C.ind, 'tp', 'home') + (d.t3.show ? cb(this._t('CARICHI 3F') + ' ' + this._fw(d.t3.tot), C.ind, 'tp', 'hub') : '') + bchip + this._etaChip({ b: d.net, soc: d.soc }, cap, mn) + this._blChip();
    if (this._bpOpen) this._renderBatPop();
  }
  _renderBatPop() {
    const pop = this._$('bpop'); const body = this._$('bpbody'); if (!pop || !body) return;
    this._popOn(pop, !!this._bpOpen); if (!this._bpOpen) return;
    const c = this._config; const d = this._multiData(); const C = FV_COL;
    const rows = d.inv.map((v, i) => ({ v, i })).filter((x) => x.v.bon);
    const gin = rows.filter((x) => x.v.bw > 5); const gout = rows.filter((x) => x.v.bw < -5); const net = d.net;
    const eq = Math.abs(net) < 20; const vcol = eq ? '#9fb0c4' : net > 0 ? C.bat : C.red; const sg = (w) => (w >= 0 ? '+' : '−') + this._fw(Math.abs(w));
    const mx = Math.max(1500, ...rows.map((x) => Math.abs(x.v.bw)));
    const lab = (t) => `<div class="mono" style="font-size:10px;letter-spacing:.14em;color:rgba(255,255,255,.55)">${t}</div>`;
    const box = (l, v, col, big) => `<div style="padding:${big ? '12px 14px' : '10px 14px'};border-radius:${big ? 16 : 14}px;${big ? 'border:1px solid rgba(255,255,255,.12)' : 'background:' + col + '12'}">${lab(l)}<div style="font-size:${big ? 26 : 14.5}px;font-weight:${big ? 700 : 600};color:${col};white-space:nowrap;margin-top:2px">${fvEsc(v)}</div></div>`;
    const list = rows.map(({ v, i }) => {
      const iv = c.inverters[i]; const col = v.bw > 5 ? C.bat : v.bw < -5 ? C.red : '#9fb0c4'; const wd = Math.abs(v.bw) / mx * 50;
      return `<div style="padding:10px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.1);display:flex;flex-direction:column;gap:7px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><div><div style="font-size:14px;font-weight:600">${fvEsc((iv.battery && iv.battery.name) || this._t('Batteria {0}', i + 1))}</div><div class="mono" style="font-size:10px;letter-spacing:.08em;color:rgba(255,255,255,.5)">${fvEsc((iv.name || this._t('Inverter {0}', i + 1)) + (v.soc != null ? ' · ' + this._f(v.soc, 0) + ' %' : ''))}</div></div><div style="text-align:right"><div style="font-size:16px;font-weight:700;color:${col}">${fvEsc(sg(v.bw))}</div><div class="mono" style="font-size:9.5px;letter-spacing:.1em;color:${col}">${v.bw > 5 ? this._t('IN CARICA') : v.bw < -5 ? this._t('IN SCARICA') : this._t('FERMA')}</div></div></div>
        <div style="position:relative;height:6px;border-radius:3px;background:rgba(255,255,255,.07)"><i style="position:absolute;top:0;bottom:0;left:${(v.bw >= 0 ? 50 : 50 - wd).toFixed(1)}%;width:${wd.toFixed(1)}%;background:${col};border-radius:3px"></i><b style="position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:rgba(255,255,255,.4)"></b></div></div>`;
    }).join('');
    const sheet = pop.querySelector('.sheet'); if (sheet) { sheet.style.borderColor = vcol + '80'; sheet.style.boxShadow = '0 0 50px ' + vcol + '2e'; }
    body.innerHTML = `<div style="padding:18px 20px 22px;display:flex;flex-direction:column;gap:14px">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px"><div><div class="mono" style="font-size:11px;letter-spacing:.16em;color:rgba(255,255,255,.7)">${this._t('BATTERIE · TOTALE')}</div><div style="font-size:12.5px;color:rgba(255,255,255,.55);margin-top:3px">${this._t(rows.length === 1 ? '{0} batteria, una per inverter' : '{0} batterie, una per inverter', rows.length)}</div></div><button type="button" class="xb" data-act="bpclose" aria-label="${this._t('Chiudi')}">${fvIcon('x', '#fff', 16, 2)}</button></div>
      <span class="mono" style="align-self:flex-start;padding:8px 14px;border-radius:999px;border:1px solid ${vcol}66;background:${vcol}18;font-size:11px;letter-spacing:.12em;color:${vcol}">${eq ? this._t('IN EQUILIBRIO') : net > 0 ? this._t('IN CARICA') : this._t('IN SCARICA')}</span>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">${box(this._t('POTENZA NETTA'), sg(net), vcol, true)}${box(this._t('CARICA MEDIA'), d.soc != null ? this._f(d.soc, 0) + ' %' : '—', vcol, true)}</div>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">${box(this._t('ENTRA · {0} batt.', gin.length), gin.length ? '+' + this._fw(gin.reduce((a, x) => a + x.v.bw, 0)) : '—', C.bat, false)}${box(this._t('ESCE · {0} batt.', gout.length), gout.length ? '−' + this._fw(-gout.reduce((a, x) => a + x.v.bw, 0)) : '—', C.red, false)}</div>
      <div style="display:flex;flex-direction:column;gap:8px">${list}</div></div>`;
  }

  /* ---------- indicatori ---------- */
  _indVal(i) { const it = this._config.indicators[i]; return it ? this._raw(it.entity) : null; }
  _renderTiles() {
    const c = this._config; const el = this._$('tiles'); if (!el) return;
    if (!c.indicators.length) { el.innerHTML = ''; return; }
    const lk = c.indicators_look || ''; const ring = lk !== 'tiles' && lk !== 'barsT'; const ringT = lk === 'ringT'; const barT = lk === 'barsT';
    const items = c.indicators.map((it, i) => {
      const v = this._indVal(i); const col = fvColorOf(it, v, '#5fd0ff'); const sel = this._sel && this._sel.kind === 'ind' && this._sel.i === i;
      const mn = it.min != null && it.min !== '' ? +it.min : 0; const mx = it.max != null && it.max !== '' ? +it.max : 100;
      /* se la scala attraversa lo zero (min < 0 < max) lo zero va nel punto giusto e la barra parte da lì */
      const zc = mn < 0 && mx > 0; const z = zc ? -mn / (mx - mn) : 0; const f = v == null ? (zc ? z : 0) : fvClamp((v - mn) / ((mx - mn) || 1), 0, 1);
      const u = it.unit != null && it.unit !== '' ? it.unit : this._unit(it.entity); const txt = v == null ? '—' : this._f(v, it.decimals) + (u ? ' ' + u : '');
      const bd = sel ? col : (v != null && f > .01 ? col + '55' : 'rgba(255,255,255,.08)');
      /* aspetti «a soglie visibili»: fasce delle soglie sempre visibili sbiadite, riempimento acceso dallo zero al valore */
      if (ringT || barT) {
        const bz = fvBands(it, '#5fd0ff'); const bs = [{ f: -Infinity, c: bz.base }].concat(bz.on ? bz.rows : []); const pcf = (x) => fvClamp((x - mn) / ((mx - mn) || 1), 0, 1);
        const zn = bs.map((q, k) => ({ a: k ? pcf(q.f) : 0, b: k < bs.length - 1 ? pcf(bs[k + 1].f) : 1, c: q.c })); const lo = Math.min(z, f); const hi = Math.max(z, f);
        const bdT = sel ? col : (v != null && Math.abs(f - z) > .01 ? col + '55' : 'rgba(255,255,255,.08)');
        if (barT) {
          const zs = zn.map((q) => { const ll = Math.max(q.a, lo); const lw = Math.max(0, Math.min(q.b, hi) - ll); return `<i style="left:${(q.a * 100).toFixed(2)}%;width:${((q.b - q.a) * 100).toFixed(2)}%;background:${q.c};opacity:.22"></i>${lw > 1e-4 ? `<i style="left:${(ll * 100).toFixed(2)}%;width:${(lw * 100).toFixed(2)}%;background:${q.c};box-shadow:0 0 10px ${q.c}"></i>` : ''}`; }).join('');
          return `<button type="button" class="tile" data-act="open" data-kind="ind" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(it)))}" style="border-color:${bdT};background:${sel ? col + '18' : 'rgba(255,255,255,.04)'};box-shadow:${sel ? '0 0 22px ' + col + '55' : 'none'}">
        <span class="tl">${fvEsc(this._name(it).toUpperCase())}</span><span class="tv" style="color:${col}">${fvEsc(txt)}</span>
        <span class="tbz">${zs}${zc ? `<b style="left:${(z * 100).toFixed(2)}%"></b>` : ''}</span></button>`;
        }
        const A = (x) => (135 + 270 * x) * Math.PI / 180; const P = (x, r) => (60 + r * Math.cos(A(x))).toFixed(2) + ' ' + (60 + r * Math.sin(A(x))).toFixed(2);
        const rp = (t0, t1) => (t1 - t0 > 1e-4 ? `M${P(t0, 46)}A46 46 0 ${270 * (t1 - t0) > 180 ? 1 : 0} 1 ${P(t1, 46)}` : '');
        const rz = zn.map((q) => { const d0 = rp(q.a, q.b); return d0 ? `<path d="${d0}" fill="none" stroke="${q.c}" stroke-width="7" stroke-opacity=".22"/>` : ''; }).join('');
        const rl = zn.map((q) => { const d1 = rp(Math.max(q.a, lo), Math.min(q.b, hi)); return d1 ? `<path d="${d1}" fill="none" stroke="${q.c}" stroke-width="7" style="filter:drop-shadow(0 0 5px ${q.c})"/>` : ''; }).join('');
        return `<button type="button" class="rt" data-act="open" data-kind="ind" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(it)))}" style="border-color:${bdT};background:${sel ? col + '18' : 'rgba(255,255,255,.04)'};box-shadow:${sel ? '0 0 22px ' + col + '55' : 'none'}">
          <span class="rw"><svg viewBox="0 0 120 112" style="width:100%;display:block" aria-hidden="true">${rz}${rl}${zc ? `<path d="M${P(z, 37)}L${P(z, 54)}" stroke="rgba(255,255,255,.9)" stroke-width="2" stroke-linecap="round"/>` : ''}</svg><span class="rv" style="color:${col}">${fvEsc(txt)}</span></span>
          <span class="rl">${fvEsc(this._name(it).toUpperCase())}</span></button>`;
      }
      if (ring && zc) {
        const A = (x) => (135 + 270 * x) * Math.PI / 180; const P = (x, r) => (60 + r * Math.cos(A(x))).toFixed(1) + ' ' + (60 + r * Math.sin(A(x))).toFixed(1); const d = Math.abs(f - z) < .004 ? .004 * (f >= z ? 1 : -1) : f - z; const e = z + d;
        return `<button type="button" class="rt" data-act="open" data-kind="ind" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(it)))}" style="border-color:${bd};background:${Math.abs(f - z) > .01 ? col + '12' : 'rgba(255,255,255,.03)'};box-shadow:${sel ? '0 0 22px ' + col + '55' : 'none'}">
          <span class="rw"><svg viewBox="0 0 120 112" style="width:100%;display:block" aria-hidden="true"><path d="M27.5 92.5A46 46 0 1 1 92.5 92.5" fill="none" stroke="rgba(255,255,255,.1)" stroke-width="7" stroke-linecap="round"/><path d="M${P(z, 38)}L${P(z, 54)}" stroke="rgba(255,255,255,.45)" stroke-width="2"/><path d="M${P(z, 46)}A46 46 0 ${Math.abs(d) * 270 > 180 ? 1 : 0} ${d >= 0 ? 1 : 0} ${P(e, 46)}" fill="none" stroke="${col}" stroke-width="7" stroke-linecap="round" style="filter:drop-shadow(0 0 6px ${col})"/></svg><span class="rv">${fvEsc(txt)}</span></span>
          <span class="rl">${fvEsc(this._name(it).toUpperCase())}</span></button>`;
      }
      if (ring) {
        const ff = Math.max(.004, f); const b = (135 + 270 * ff) * Math.PI / 180; const rx = (60 + 46 * Math.cos(b)).toFixed(1); const ry = (60 + 46 * Math.sin(b)).toFixed(1);
        return `<button type="button" class="rt" data-act="open" data-kind="ind" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(it)))}" style="border-color:${bd};background:${f > .01 ? col + '12' : 'rgba(255,255,255,.03)'};box-shadow:${sel ? '0 0 22px ' + col + '55' : 'none'}">
          <span class="rw"><svg viewBox="0 0 120 112" style="width:100%;display:block" aria-hidden="true"><path d="M27.5 92.5A46 46 0 1 1 92.5 92.5" fill="none" stroke="rgba(255,255,255,.1)" stroke-width="7" stroke-linecap="round"/><path d="M27.5 92.5A46 46 0 ${270 * ff > 180 ? 1 : 0} 1 ${rx} ${ry}" fill="none" stroke="${col}" stroke-width="7" stroke-linecap="round" style="filter:drop-shadow(0 0 6px ${col})"/></svg><span class="rv">${fvEsc(txt)}</span></span>
          <span class="rl">${fvEsc(this._name(it).toUpperCase())}</span></button>`;
      }
      return `<button type="button" class="tile" data-act="open" data-kind="ind" data-i="${i}" aria-label="${fvEsc(this._t('Storico {0}', this._name(it)))}" style="border-color:${bd};background:${sel ? col + '18' : col + '12'};box-shadow:${sel ? '0 0 22px ' + col + '55' : 'none'}">
        <span class="tl">${fvEsc(this._name(it).toUpperCase())}</span><span class="tv" style="color:${col}">${fvEsc(txt)}</span>
        <span class="tb">${zc ? `<i style="position:absolute;top:0;bottom:0;left:${(Math.min(f, z) * 100).toFixed(1)}%;width:${(Math.abs(f - z) * 100).toFixed(1)}%;background:${col}"></i><b style="position:absolute;left:${(z * 100).toFixed(1)}%;top:0;bottom:0;width:1px;background:rgba(255,255,255,.5)"></b>` : `<i style="width:${(f * 100).toFixed(1)}%;background:${col}"></i>`}</span></button>`;
    }).join('');
    el.innerHTML = `<div class="hh" style="margin-bottom:10px"><span>${this._t('INDICATORI')}</span><span style="color:rgba(255,255,255,.5);letter-spacing:.08em;font-size:10px">${this._t('TOCCA PER LO STORICO')}</span></div><div class="tiles ${ring ? 'rings' : ''}">${items}</div>`;
  }

  /* ---------- storico: dati ---------- */
  /* riduce i punti senza perdere i gradini: per ogni intervallo tiene primo, minimo, massimo e ultimo, in ordine di tempo */
  _decimate(a, n, t0, t1) {
    if (a.length <= n * 2) return a; const w = (t1 - t0) / n; const out = []; let i = 0;
    while (i < a.length) {
      const b = Math.max(0, Math.floor((a[i][0] - t0) / w)); let j = i; let mn = a[i][1] == null ? -1 : i; let mx = mn;
      while (j + 1 < a.length && Math.max(0, Math.floor((a[j + 1][0] - t0) / w)) === b) { j++; if (a[j][1] == null) continue; if (mn < 0 || a[j][1] < a[mn][1]) mn = j; if (mx < 0 || a[j][1] > a[mx][1]) mx = j; }
      const keep = new Set([i, j]); if (mn >= 0) { keep.add(mn); keep.add(mx); } for (let x = i; x <= j; x++) if (a[x][1] == null) keep.add(x); Array.from(keep).sort((p, q) => p - q).forEach((x) => out.push(a[x])); i = j + 1;
    }
    return out;
  }
  async _fetch(id, rg) {
    const R = FV_RANGES[rg]; const t1 = Date.now(); const t0 = t1 - R.ms; const iso = (t) => new Date(t).toISOString(); let pts = null; let lin = false;
    if (R.stats) {
      try {
        const res = await this._hass.callWS({ type: 'recorder/statistics_during_period', start_time: iso(t0), end_time: iso(t1), statistic_ids: [id], period: 'hour', types: ['mean'] });
        const arr = res && res[id];
        if (arr && arr.length) { pts = arr.map((x) => [typeof x.start === 'number' ? x.start : Date.parse(x.start), x.mean]).filter((p) => p[1] != null && !isNaN(p[0])); lin = true; }
      } catch (err) { /* ripiego sullo storico */ }
    }
    if (!pts) {
      const res = await this._hass.callWS({ type: 'history/history_during_period', start_time: iso(t0), end_time: iso(t1), entity_ids: [id], include_start_time_state: true, minimal_response: true, no_attributes: true, significant_changes_only: false });
      const arr = (res && res[id]) || [];
      pts = arr.map((x) => [Math.max(t0, x.lu != null ? x.lu * 1000 : Date.parse(x.last_updated)), parseFloat(x.s != null ? x.s : x.state)]).filter((p) => !isNaN(p[0])).map((p) => [p[0], isNaN(p[1]) ? null : p[1]]);
    }
    const u = this._unit(id); const k = u === 'kW' ? 1000 : 1; if (k !== 1) pts = pts.map((p) => [p[0], p[1]]);
    pts.sort((p, q) => p[0] - q[0]);
    return { pts: lin ? pts : this._decimate(pts, 500, t0, t1), t0, t1, lin };
  }
  _need(id, rg) {
    if (!id || !this._hass) return; const k = id + '|' + rg; if (this._cache[k] || this._loading[k]) return; this._loading[k] = true;
    this._fetch(id, rg).then((r) => { this._cache[k] = r; }).catch(() => { const t1 = Date.now(); this._cache[k] = { pts: [], t0: t1 - FV_RANGES[rg].ms, t1 }; })
      .then(() => { delete this._loading[k]; this._paint('p'); this._paint('h'); this._paint('q'); });
  }
  _loadAll() {
    const spec = this._panelSpec(); if (spec) { spec.ents.forEach((e) => this._need(e, this._prng)); this._tpNeed(spec); }
    const td = this._tdSpec(); if (td) td.ents.forEach((e) => this._need(e, this._prng));
    this._config.history.series.forEach((s) => this._need(s.entity, this._hrng));
  }

  /* ---------- storico: disegno ---------- */
  _tfmt(t, rg) {
    const o = rg === '24h' ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' };
    return new Date(t).toLocaleString(this._lang(), o);
  }
  /* serie di un grafico: entità diretta, oppure corrente = potenza / tensione, oppure somma di più entità */
  _series(s, rg) {
    const K = (e) => this._cache[e + '|' + rg]; let c = null; let pts = [];
    if (s.derive && s.derive.type === 'sum') {
      const cs = s.derive.ents.map(K);
      if (cs.every(Boolean)) {
        c = cs[0]; const times = Array.from(new Set([].concat(...cs.map((x) => x.pts.map((p) => p[0]))))).sort((a, b) => a - b); const ix = cs.map(() => 0); const last = cs.map(() => null);
        const wt = s.derive.w || []; times.forEach((t) => { cs.forEach((x, k) => { while (ix[k] < x.pts.length && x.pts[ix[k]][0] <= t) { last[k] = x.pts[ix[k]][1]; ix[k]++; } }); pts.push([t, last.some((v) => v != null) ? last.reduce((a, v, k) => a + (v || 0) * (wt[k] ?? 1), 0) : null]); });
      }
    } else if (s.derive) {
      const cp = K(s.derive.p); const cv = K(s.derive.v);
      if (cp && cv) {
        c = cp; const kp = this._unit(s.derive.p) === 'kW' ? 1000 : 1; const vs = cv.pts.filter((x) => x[1] != null); let j = 0;
        pts = cp.pts.map((p) => { if (p[1] == null) return [p[0], null]; while (j + 1 < vs.length && vs[j + 1][0] <= p[0]) j++; const v = vs.length ? vs[j][1] : null; return [p[0], v > 20 ? p[1] * kp / v : null]; });
      }
    } else { c = K(s.entity); pts = c ? c.pts : []; }
    if (s.neg) pts = pts.map((p) => [p[0], p[1] == null ? null : -p[1]]);
    return { c, pts };
  }
  _model(list, rg, o) {
    const R = FV_RANGES[rg]; let t1 = Date.now(); let t0 = t1 - R.ms; let lo = Infinity; let hi = -Infinity; let any = false;
    const series = list.map((s) => {
      const r = this._series(s, rg); const c = r.c; const pts = r.pts; if (c) { t0 = c.t0; t1 = c.t1; }
      pts.forEach((p) => { if (p[1] == null) return; if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; any = true; });
      return Object.assign({}, s, { pts, lin: !!(c && c.lin) });
    });
    if (!any) return { t0, t1, series, empty: true, loading: list.some((s) => (s.derive ? s.derive.ents : [s.entity]).some((e) => this._loading[e + '|' + rg])) };
    if (o.pct) { lo = 0; hi = 100; } else if (o.fit) { hi += o.fit; lo = lo < 0 ? lo - o.fit : 0; } else {
      const nonneg = lo >= 0;
      if (o.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      const pad = (hi - lo) * .12 || 1; lo = lo - pad; if (nonneg && !o.zero) lo = Math.max(0, lo); hi += pad;
    }
    const n = o.ticks || 4; const ticks = [];
    if (o.pct) { for (let k = 0; k < n; k++) ticks.push(lo + (hi - lo) * k / (n - 1)); }
    else if (o.fit) {
      const raw = (hi - lo) / 9; const mag = Math.pow(10, Math.floor(Math.log10(raw))); const nf = raw / mag; const st = (nf <= 1 ? 1 : nf <= 2 ? 2 : nf <= 5 ? 5 : 10) * mag;
      for (let j = Math.ceil(lo / st - 1e-9); j * st <= hi + 1e-9; j++) ticks.push(j * st || 0);
    } else {
      const raw = (hi - lo) / (n - 1); const mag = Math.pow(10, Math.floor(Math.log10(raw))); const nf = raw / mag; const st = (nf <= 1 ? 1 : nf <= 2 ? 2 : nf <= 5 ? 5 : 10) * mag;
      lo = Math.floor(lo / st) * st; const k = Math.max(1, Math.ceil((hi - lo) / st - 1e-9)); hi = lo + st * k;
      for (let j = 0; j <= k; j++) ticks.push(lo + st * j);
    }
    let w0 = t0; let w1 = t1;
    if (o.win) { this._hfull = { t0, t1 }; const z = this._hz; if (z && z.t0 >= t0 - 1 && z.t1 <= t1 + 1 && z.t1 - z.t0 < t1 - t0 - 1) { w0 = z.t0; w1 = z.t1; } else this._hz = null; }
    return { t0: w0, t1: w1, ft0: t0, ft1: t1, series, lo, hi, ticks, rg };
  }
  _xlabels(m) {
    const n = 5; const out = [];
    for (let k = 0; k < n; k++) {
      const t = m.t0 + (m.t1 - m.t0) * k / (n - 1);
      out.push(m.rg === '24h' || m.t1 - m.t0 <= 26 * 36e5 ? new Date(t).toLocaleTimeString(this._lang(), { hour: '2-digit', minute: '2-digit' }) : new Date(t).toLocaleDateString(this._lang(), { day: '2-digit', month: '2-digit' }));
    }
    return out;
  }
  _paint(kind) {
    const yax = this._$(kind + 'y'); const plot = this._$(kind + 'p'); const xl = this._$(kind + 'x'); if (!yax || !plot || !xl) return;
    let m; let H; let o = {}; let extra = {};
    if (kind === 'p' || kind === 'q') {
      const spec = kind === 'p' ? this._panelSpec() : this._tdSpec(); if (!spec) return;
      H = 170; o = { pct: spec.unit === '%', ticks: spec.unit === '%' ? 5 : 4, zero: !!spec.bi };
      m = this._model([{ entity: spec.entity, derive: spec.derive, neg: spec.neg, color: spec.col, name: spec.name, unit: spec.unit, dec: spec.dec }], this._prng, o);
      extra = { spec };
    } else {
      const h = this._config.history; H = 240; const u0 = (h.series.find((x) => x.entity) || {}).entity; o = { zero: true, ticks: 7, fit: this._unit(u0) === 'kW' ? 0.5 : 500, win: true };
      m = this._model(h.series.filter((s) => s.entity).map((s, k) => ({ entity: s.entity, color: fvHex(s.color, ['#5fd0ff', '#ffb43a', '#6f9bff', '#2ee87a', '#ff8a5c', '#b28cff'][k % 6]), name: this._name(s), unit: this._unit(s.entity), dec: 0 })), this._hrng, o);
    }
    if (m.empty) { yax.innerHTML = ''; xl.innerHTML = ''; this._cm[kind] = null; plot.innerHTML = `<svg viewBox="0 0 600 ${H}" preserveAspectRatio="none" style="height:${kind === 'h' ? (this._config.history.height || 260) : H}px"></svg><div class="nod">${m.loading ? this._t('Carico lo storico…') : this._t('Nessun dato nel periodo')}</div>`; return; }
    const W = 600; const Y = (v) => H - 5 - (v - m.lo) / (m.hi - m.lo) * (H - 10); const X = (t) => (t - m.t0) / (m.t1 - m.t0) * W;
    let svg = m.ticks.map((t) => `<line x1="0" x2="${W}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}" stroke="rgba(255,255,255,.07)" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join('');
    if ((kind === 'h' || (extra.spec && extra.spec.bi)) && m.lo < 0 && m.hi > 0) svg += `<line x1="0" x2="${W}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}" stroke="rgba(255,255,255,.25)" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    let stroke = null;
    if (kind !== 'h' && m.rg !== '24h') for (let d = 1; d < 7; d++) { const x = (d / 7 * W).toFixed(1); svg += `<line x1="${x}" x2="${x}" y1="0" y2="${H}" stroke="rgba(255,255,255,.05)" stroke-width="1" vector-effect="non-scaling-stroke"/>`; }
    if (kind !== 'h' && extra.spec.bands && extra.spec.bands.on) {
      const bands = [{ f: -Infinity, c: extra.spec.bands.base }].concat(extra.spec.bands.rows); const cl = (q) => fvClamp(q, 0, H); let stops = '';
      for (let k = bands.length - 1; k >= 0; k--) {
        const top = k + 1 < bands.length ? cl(Y(bands[k + 1].f)) : 0; const bot = k === 0 ? H : cl(Y(bands[k].f));
        stops += `<stop offset="${(top / H * 100).toFixed(2)}%" stop-color="${bands[k].c}"/><stop offset="${(bot / H * 100).toFixed(2)}%" stop-color="${bands[k].c}"/>`;
      }
      svg = `<defs><linearGradient id="fvtg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}">${stops}</linearGradient></defs>` + svg;
      bands.slice(1).filter((b) => b.f > m.lo && b.f < m.hi).forEach((b) => { svg += `<line x1="0" x2="${W}" y1="${Y(b.f).toFixed(1)}" y2="${Y(b.f).toFixed(1)}" stroke="${b.c}" stroke-opacity=".55" stroke-width="1" stroke-dasharray="5 5" vector-effect="non-scaling-stroke"/>`; });
      stroke = 'url(#fvtg)';
    }
    const base0 = kind !== 'h' ? Y(Math.max(m.lo, 0)) : Y(0);
    m.series.forEach((s) => {
      if (!s.pts.length) return; const segs = []; let cur = null; let prev = null;
      /* lo storico registra solo i cambi di stato: il valore resta invariato fino al cambio successivo (gradino, non rampa); i periodi "non disponibile" restano vuoti */
      s.pts.forEach((p) => {
        if (p[1] == null) { if (cur) { if (!s.lin && prev) cur.push([X(p[0]), Y(prev[1])]); segs.push(cur); cur = null; } prev = null; return; }
        if (!cur) cur = []; if (s.lin) cur.push([X(p[0]), Y(p[1])]); else { if (prev) cur.push([X(p[0]), Y(prev[1])]); cur.push([X(p[0]), Y(p[1])]); } prev = p;
      });
      if (cur) { if (!s.lin && prev && prev[0] < m.t1) cur.push([X(m.t1), Y(prev[1])]); segs.push(cur); }
      segs.forEach((q) => {
      if (!q.length) return; const pts = q.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
      if (kind !== 'h' || (this._config.history.look === 'areas')) svg += `<polygon points="${q[0][0].toFixed(1)},${base0.toFixed(1)} ${pts} ${q[q.length - 1][0].toFixed(1)},${base0.toFixed(1)}" fill="${stroke || s.color}" fill-opacity="${kind !== 'h' ? .14 : .1}"/>`;
      svg += `<polyline points="${pts}" fill="none" stroke="${stroke || s.color}" stroke-width="${kind !== 'h' ? 2 : 1.8}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
      });
    });
    const hpx = kind !== 'h' ? 170 : (this._config.history.height || 260);
    const fmt = (v) => this._f(v, m.series[0].dec != null && kind !== 'h' ? (m.series[0].dec === '' ? null : m.series[0].dec) : 0);
    yax.style.height = hpx + 'px';
    yax.innerHTML = m.ticks.map((t) => `<span style="top:${(Y(t) / H * 100).toFixed(2)}%">${kind !== 'h' ? fvEsc(this._fmtv(t, m.series[0])) : fvEsc(fmt(t))}</span>`).join('');
    plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${hpx}px" aria-hidden="true">${svg}</svg><span class="cur"></span>${m.series.map((s) => `<span class="dot" style="background:${s.color};box-shadow:0 0 10px ${s.color}"></span>`).join('')}${kind === 'h' ? `<span class="band"></span><span class="zh">${fvEsc(this._t(matchMedia('(pointer:coarse)').matches ? 'Pizzica per zoomare · doppio tocco = reset' : 'Trascina per ingrandire · doppio click = reset'))}</span>` : '<span class="tip"></span>'}`;
    xl.innerHTML = this._xlabels(m).map((x) => `<span>${x}</span>`).join('') + (kind === 'h' ? '<span class="tch"></span>' : '');
    this._cm[kind] = { m, Y, H };
    if (kind === 'h') this._hzUi();
    if (kind === 'p') { this._patchStats(m); this._paintMinis(); }
    if (kind === 'q') this._patchStats(m, 'qst', extra.spec);
  }
  _patchStats(m, id, sp) {
    const el = this._$(id || 'pst'); if (!el) return; const s = m.series[0]; const v = s.pts.map((p) => p[1]).filter((x) => x != null); if (!v.length) { el.innerHTML = ''; return; }
    const f = (x) => this._fmtv(x, s); const avg = v.reduce((a, b) => a + b, 0) / v.length; sp = sp || this._panelSpec();
    if (sp && sp.tp) {
      const e = this._tpEn(sp.en, m.rg); const ev = e && e.v != null ? (e.v < 1 ? Math.round(e.v * 1000) + ' Wh' : this._f(e.v, e.v < 10 ? 2 : 1) + ' kWh') : '…';
      el.innerHTML = [[this._t(m.rg === '24h' ? 'MASSIMO 24 ORE' : 'MASSIMO 7 GIORNI'), f(Math.max(...v))], [this._t('MEDIA'), f(avg)]].map(([l, x]) => `<div><span>${l}</span><b>${fvEsc(x)}</b></div>`).join('') + `<div><span>${this._t(m.rg === '24h' ? 'ENERGIA 24 ORE' : 'ENERGIA 7 GIORNI')}</span><b>${fvEsc(ev)}</b>${e ? `<em class="mono" style="color:${e.col}">${fvEsc(e.tag)}</em>` : ''}</div>`;
      return;
    }
    el.innerHTML = [[this._t('MIN'), Math.min(...v)], [this._t('MEDIA'), avg], [this._t('MAX'), Math.max(...v)]].map(([l, x]) => `<div><span>${l}</span><b>${fvEsc(f(x))}</b></div>`).join('');
  }
  /* i 3 grafici piccoli delle fasi nel popup trifase */
  _paintMinis() {
    const sp = this._panelSpec(); if (!sp || !sp.tp || !sp.phases) return;
    sp.phases.forEach((ph, i) => {
      const el = this._$('t3mp' + i); if (!el || !ph) return; const m = this._model([{ derive: ph.derive, color: FV_PC[i] }], this._prng, { zero: true, ticks: 3 });
      if (m.empty) { el.innerHTML = `<span class="nod" style="font-size:10px">${m.loading ? '…' : this._t('Nessun dato')}</span>`; return; }
      const W = 300; const H = 70; const Y = (v) => H - 3 - (v - m.lo) / (m.hi - m.lo) * (H - 6); const X = (t) => (t - m.t0) / (m.t1 - m.t0) * W; let svg = '';
      m.series.forEach((s) => { const q = []; let prev = null; s.pts.forEach((pt) => { if (pt[1] == null) return; if (!s.lin && prev) q.push([X(pt[0]), Y(prev[1])]); q.push([X(pt[0]), Y(pt[1])]); prev = pt; }); if (prev && !s.lin) q.push([W, Y(prev[1])]); if (!q.length) return; const pts = q.map((x) => x[0].toFixed(1) + ',' + x[1].toFixed(1)).join(' ');
        svg += `<polygon points="${q[0][0].toFixed(1)},${Y(Math.max(0, m.lo)).toFixed(1)} ${pts} ${q[q.length - 1][0].toFixed(1)},${Y(Math.max(0, m.lo)).toFixed(1)}" fill="${FV_PC[i]}" fill-opacity=".16"/><polyline points="${pts}" fill="none" stroke="${FV_PC[i]}" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`; });
      el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${svg}</svg><span class="t3mx mono">${fvEsc(this._fw(m.hi))}</span>`;
    });
  }
  _plotOf(e) { const p = e.composedPath ? e.composedPath() : []; return p.find((n) => n && n.classList && n.classList.contains('cplot')); }
  _pmove(e) {
    if (this._hsb && this._hsb.id === e.pointerId) { this._sbMove(e); return; }
    const pl = this._plotOf(e); if (!pl) return; const kind = pl.dataset.k; const cm = this._cm[kind]; if (!cm) return;
    if (kind === 'h') { this._hmove(e, pl, cm); return; }
    const r = pl.getBoundingClientRect(); if (!r.width) return; const f = fvClamp((e.clientX - r.left) / r.width, 0, 1); const m = cm.m; const t = m.t0 + f * (m.t1 - m.t0);
    const cur = pl.querySelector('.cur'); const dots = pl.querySelectorAll('.dot'); const tip = pl.querySelector('.tip'); if (!cur || !tip) return;
    cur.style.display = 'block'; cur.style.left = (f * 100) + '%'; let rows = '';
    m.series.forEach((s, k) => {
      const a = s.pts; if (!a.length) { dots[k].style.display = 'none'; return; }
      let lo = 0; let hi = a.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid][0] <= t) lo = mid; else hi = mid - 1; }
      const v = a[lo][1]; const d = dots[k]; if (v == null) { d.style.display = 'none'; rows += `<span class="tr"><i style="background:${s.color}"></i><span style="flex:1;color:rgba(255,255,255,.8)">${fvEsc(s.name)}</span><b style="color:rgba(255,255,255,.5)">${this._t('non disp.')}</b></span>`; return; } d.style.display = 'block'; d.style.left = (f * 100) + '%'; d.style.top = (cm.Y(v) / cm.H * 100).toFixed(2) + '%';
      const sp = kind === 'p' ? this._panelSpec() : kind === 'q' ? this._tdSpec() : null; const colr = sp ? fvColorOf(sp.ind, v, sp.col) : s.color;
      d.style.background = colr; d.style.boxShadow = '0 0 10px ' + colr;
      rows += `<span class="tr"><i style="background:${colr}"></i><span style="flex:1;color:rgba(255,255,255,.8)">${fvEsc(s.name)}</span><b style="color:${colr}">${fvEsc(kind !== 'h' ? this._fmtv(v, s) : this._f(v, s.dec === '' ? null : s.dec) + (s.unit ? ' ' + s.unit : ''))}</b></span>`;
    });
    tip.innerHTML = `<span class="tt">${fvEsc(this._tfmt(t, m.rg))}</span>${rows}`;
    tip.style.display = 'flex'; tip.style.left = (f * 100) + '%'; tip.style.transform = f < .15 ? 'translateX(10px)' : f > .85 ? 'translateX(calc(-100% - 10px))' : 'translateX(-50%)';
  }
  _pleave(e) {
    const pl = this._plotOf(e); if (!pl) return;
    if (pl.dataset.k === 'h') { if (this._hsel && this._hsel.id === e.pointerId) return; this._hclear(pl); return; }
    pl.querySelectorAll('.dot').forEach((d) => { d.style.display = 'none'; }); const c = pl.querySelector('.cur'); const t = pl.querySelector('.tip'); if (c) c.style.display = 'none'; if (t) t.style.display = 'none';
  }

  /* ---------- grafico in fondo: cursore con legenda viva, zoom (selezione col mouse, pizzico col dito) e barra di scorrimento ---------- */
  _hMin() { return this._hrng === '24h' ? 36e5 : 4 * 36e5; }
  _hSet(t0, t1) {
    const f = this._hfull; if (!f) return; const full = f.t1 - f.t0; const span = Math.max(Math.min(this._hMin(), full), Math.min(full, t1 - t0)); const c = (t0 + t1) / 2; let a = c - span / 2;
    if (a < f.t0) a = f.t0; if (a + span > f.t1) a = f.t1 - span;
    this._hz = span >= full - 1 ? null : { t0: a, t1: a + span }; this._paint('h');
  }
  _hzUi() {
    const hz = this._$('hz'); const sw = this._$('hsbw'); if (!hz || !sw) return; const cm = this._cm.h; const m = cm && cm.m;
    const z = !!(m && m.ft0 != null && m.t1 - m.t0 < m.ft1 - m.ft0 - 1); hz.style.display = z ? 'inline-flex' : 'none'; sw.style.display = z ? 'flex' : 'none'; if (!z) return;
    const full = m.ft1 - m.ft0; const fx = full / (m.t1 - m.t0); const o = m.rg === '24h' ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' };
    const lab = (t) => new Date(t).toLocaleString(this._lang(), o);
    this._$('hzb').textContent = '×' + (fx >= 10 ? Math.round(fx) : fx.toFixed(1).replace('.', ',')) + ' · ' + lab(m.t0) + ' → ' + lab(m.t1);
    const th = this._$('hsbt'); th.style.left = ((m.t0 - m.ft0) / full * 100).toFixed(2) + '%'; th.style.width = ((m.t1 - m.t0) / full * 100).toFixed(2) + '%';
  }
  _hcur(pl, cm, f) {
    const m = cm.m; const t = m.t0 + f * (m.t1 - m.t0); const cur = pl.querySelector('.cur'); const dots = pl.querySelectorAll('.dot'); if (!cur) return;
    cur.style.display = 'block'; cur.style.left = (f * 100) + '%'; this._hov = true; const lg = this._$('hl');
    m.series.forEach((s, k) => {
      const a = s.pts; const d = dots[k]; const b = lg && lg.querySelector('[data-now="' + k + '"]'); let v = null;
      if (a.length) { let lo = 0; let hi = a.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid][0] <= t) lo = mid; else hi = mid - 1; } v = a[lo][1]; }
      if (v == null) { if (d) d.style.display = 'none'; if (b) b.textContent = this._t('non disp.'); return; }
      if (d) { d.style.display = 'block'; d.style.left = (f * 100) + '%'; d.style.top = (cm.Y(v) / cm.H * 100).toFixed(2) + '%'; }
      if (b) b.textContent = this._f(v, s.dec === '' ? null : s.dec) + (s.unit ? ' ' + s.unit : '');
    });
    const xl = this._$('hx'); const ch = xl && xl.querySelector('.tch');
    if (ch) { ch.textContent = this._tfmt(t, m.rg); ch.style.display = 'block'; ch.style.left = (f * 100) + '%'; ch.style.transform = f < .12 ? 'translateX(0)' : f > .88 ? 'translateX(-100%)' : 'translateX(-50%)'; }
  }
  _hclear(pl) {
    pl.querySelectorAll('.dot').forEach((d) => { d.style.display = 'none'; }); const c = pl.querySelector('.cur'); if (c) c.style.display = 'none';
    const xl = this._$('hx'); const ch = xl && xl.querySelector('.tch'); if (ch) ch.style.display = 'none'; this._hov = false; this._patchLegend();
  }
  _hmove(e, pl, cm) {
    const r = pl.getBoundingClientRect(); if (!r.width) return; const f = fvClamp((e.clientX - r.left) / r.width, 0, 1);
    if (e.pointerType === 'touch') {
      if (this._hp[e.pointerId]) this._hp[e.pointerId].x = e.clientX; const ids = Object.keys(this._hp);
      if (this._hpz && ids.length >= 2) { const d = Math.abs(this._hp[ids[0]].x - this._hp[ids[1]].x) || 1; const z = this._hpz; const span = (z.t1 - z.t0) * z.d / d; const c = z.t0 + z.f * (z.t1 - z.t0); this._hSet(c - span * z.f, c - span * z.f + span); return; }
    }
    if (this._hsel && this._hsel.id === e.pointerId && (e.buttons & 1)) {
      this._hsel.e = f; const b = pl.querySelector('.band'); if (b) { b.style.display = 'block'; b.style.left = (Math.min(this._hsel.s, f) * 100) + '%'; b.style.width = (Math.abs(f - this._hsel.s) * 100) + '%'; }
    }
    this._hcur(pl, cm, f);
  }
  _pdown(e) {
    const path = e.composedPath ? e.composedPath() : []; const cm = this._cm.h;
    const sb = path.find((n) => n && n.dataset && n.dataset.sb);
    if (sb && cm && cm.m.ft0 != null) {
      const m = cm.m; const r = sb.getBoundingClientRect(); const f = fvClamp((e.clientX - r.left) / r.width, 0, 1); const pt = m.ft0 + f * (m.ft1 - m.ft0);
      this._hsb = { id: e.pointerId, el: sb, off: pt >= m.t0 && pt <= m.t1 ? pt - m.t0 : (m.t1 - m.t0) / 2 }; try { sb.setPointerCapture(e.pointerId); } catch (x) { /* */ } this._sbMove(e); return;
    }
    const pl = this._plotOf(e); if (!pl || pl.dataset.k !== 'h' || !cm) return; const r = pl.getBoundingClientRect(); if (!r.width) return; const f = fvClamp((e.clientX - r.left) / r.width, 0, 1);
    if (e.pointerType === 'touch') {
      this._hp[e.pointerId] = { x: e.clientX }; const ids = Object.keys(this._hp);
      if (ids.length === 2) { const fc = fvClamp(((this._hp[ids[0]].x + this._hp[ids[1]].x) / 2 - r.left) / r.width, 0, 1); this._hpz = { d: Math.abs(this._hp[ids[0]].x - this._hp[ids[1]].x) || 1, t0: cm.m.t0, t1: cm.m.t1, f: fc }; }
    } else if (e.button === 0) { this._hsel = { id: e.pointerId, s: f, e: f }; try { pl.setPointerCapture(e.pointerId); } catch (x) { /* */ } }
  }
  _sbMove(e) {
    const sb = this._hsb; const cm = this._cm.h; if (!sb || !cm) return; const m = cm.m; const r = sb.el.getBoundingClientRect(); if (!r.width) return;
    const f = fvClamp((e.clientX - r.left) / r.width, 0, 1); const pt = m.ft0 + f * (m.ft1 - m.ft0); const span = m.t1 - m.t0; this._hSet(pt - sb.off, pt - sb.off + span);
  }
  _pup(e, cancel) {
    if (this._hsb && this._hsb.id === e.pointerId) { this._hsb = null; return; }
    if (e.pointerType === 'touch') { delete this._hp[e.pointerId]; if (Object.keys(this._hp).length < 2) this._hpz = null; }
    const s = this._hsel; if (!s || s.id !== e.pointerId) return; this._hsel = null; const pl = this._$('hp'); const b = pl && pl.querySelector('.band'); if (b) b.style.display = 'none';
    const cm = this._cm.h; if (cancel || !cm) return; const m = cm.m; const sp = m.t1 - m.t0; const x1 = Math.min(s.s, s.e); const x2 = Math.max(s.s, s.e);
    if ((x2 - x1) * sp >= this._hMin() * 0.5) this._hSet(m.t0 + x1 * sp, m.t0 + x2 * sp);
  }
  _pwheel(e) {
    if (!e.ctrlKey) return; const pl = this._plotOf(e); if (!pl || pl.dataset.k !== 'h') return; const cm = this._cm.h; if (!cm) return; e.preventDefault();
    const r = pl.getBoundingClientRect(); if (!r.width) return; const f = fvClamp((e.clientX - r.left) / r.width, 0, 1); const m = cm.m; const sp = m.t1 - m.t0; const nsp = sp * (e.deltaY < 0 ? .8 : 1.25); const c = m.t0 + f * sp;
    this._hSet(c - nsp * f, c - nsp * f + nsp);
  }
  _pdbl(e) { const pl = this._plotOf(e); if (!pl || pl.dataset.k !== 'h') return; this._hz = null; this._paint('h'); }

  /* ---------- pannello dello storico (indicatore, fonte, batteria, utenza) ---------- */
  _pmet(e, x) { return e ? Object.assign({ id: 'w', label: this._t('POTENZA'), entity: e }, x || {}) : null; }
  _vmet(e) { return e ? { id: 'v', label: this._t('TENSIONE'), entity: e, unit: this._unit(e) || 'V' } : null; }
  _socEnts(l) { return [[l.soc_entity, l.soc_name], [l.soc2_entity, l.soc2_name], [l.soc3_entity, l.soc3_name]].filter((x) => x[0]).map((x) => ({ e: x[0], n: x[1] || '' })); }
  _socMets(l) { const L = this._socEnts(l); return L.map((x, k) => { const m = this._smet(x.e, L.length === 1 ? this._t('SOC AUTO') : (x.n || this._t('AUTO {0}', k + 1))); m.id = k ? 's' + (k + 1) : 's'; return m; }); }
  _socTxt(ents, short) {
    const L = (ents || []).filter(Boolean); if (!L.length) return ''; const v = (e) => { const x = this._raw(e); return x == null ? null : this._f(x, 0); };
    if (L.length === 1) { const a = v(L[0]); return a == null ? '' : 'SOC ' + a + ' %'; }
    const k = (this._rot || 0) % L.length; const a = v(L[k]) == null ? '—' : v(L[k]); return this._t('AUTO {0}', k + 1) + (short ? ' ' + a + '%' : ' · ' + a + ' %');
  }
  _alOn(sec) { const a = this._config && this._config.alerts; return !!(a && a[sec]); }
  _entBad(e) {
    if (!e || !this._hass || !this._hass.states) return false; const st = this._hass.states[e]; if (!st) return true; const sv = st.state;
    if (sv === 'unknown') return !['button', 'input_button', 'scene', 'script'].includes(fvDomain(e));
    return sv === 'unavailable' || sv === '' || sv == null || sv === 'None' || sv === 'none' || sv === 'null';
  }
  _wr(sec, ents) { return this._alOn(sec) && ents.some((e) => this._entBad(e)); }
  _wrHtml(pos) { return `<svg class="wr ${pos}" viewBox="0 0 24 22" role="img" aria-label="${fvEsc(this._t('Entità non disponibile o non valida'))}"><title>${fvEsc(this._t('Entità non disponibile o non valida'))}</title><path d="M12 1.5 23 20.5H1z" fill="#ffd24a" stroke="#0b111c" stroke-width="1.2" stroke-linejoin="round"/><path d="M12 8v6M12 16.8v.1" stroke="#0b111c" stroke-width="2" stroke-linecap="round" fill="none"/></svg>`; }
  _ageSec(sp) {
    const H = this._hass; if (!H || !H.states) return null; let mx = null;
    ((sp && sp.ents) || []).forEach((e) => { const st = e && H.states[e]; if (!st || !st.last_updated) return; const t = Date.parse(st.last_updated); if (isNaN(t)) return; const v = Math.max(0, Math.floor((Date.now() - t) / 1000)); mx = mx == null ? v : Math.max(mx, v); });
    return mx;
  }
  _agoTxt(v) { return v < 60 ? this._t('{0} s fa', v) : v < 3600 ? this._t('{0} min fa', Math.floor(v / 60)) : this._t('{0} h {1} min fa', Math.floor(v / 3600), Math.floor(v % 3600 / 60)); }
  _updHtml(sp) { const v = this._ageSec(sp); if (v == null) return ''; return `<span class="upd" data-upd="1"><i style="background:${v < 3 ? '#34d399' : 'rgba(255,255,255,.3)'};box-shadow:${v < 3 ? '0 0 6px #34d399' : 'none'}"></i><span>${fvEsc(this._t('AGGIORNATO {0}', this._agoTxt(v)))}</span></span>`; }
  _tickUpd() {
    if (!this.shadowRoot || !this._sel) return; const sp = this._panelSpec(); if (!sp) return; const els = this.shadowRoot.querySelectorAll('.upd'); if (!els.length) return; const h = this._updHtml(sp); if (!h) return;
    els.forEach((el) => { if (el.outerHTML !== h) el.outerHTML = h; });
  }
  _actOf(l) { return l && l.action_entity ? { e: l.action_entity, n: l.action_name || '', n2: l.action_name_on || '' } : null; }
  _actInfo(a) {
    const d = fvDomain(a.e); const st = this._hass && this._hass.states[a.e]; const sv = st ? st.state : null; const press = d === 'button' || d === 'input_button' || d === 'scene' || d === 'script';
    const on = !press && sv === 'on'; const pend = !!(this._actP && this._actP.e === a.e && Date.now() < this._actP.t); const na = !st || sv === 'unavailable' || (!press && sv === 'unknown');
    return { press, on, pend, na: na && !pend, bt: pend ? '…' : on ? (a.n2 || this._t('SPEGNI')) : (a.n || this._t(press ? 'AVVIA' : 'ACCENDI')), tx: press ? '' : pend ? this._t('INVIO COMANDO…') : on ? this._t('ACCESO') : na ? this._t('NON DISPONIBILE') : this._t('SPENTO') };
  }
  _actHtml(sp) {
    const a = sp && sp.act; if (!a) return ''; const i = this._actInfo(a); const G = '#34d399'; const c = i.on ? G : i.pend ? '#fbbf24' : 'rgba(255,255,255,.75)';
    return `<div class="actr" style="border-color:${i.on ? G + '80' : 'rgba(255,255,255,.18)'};background:${i.on ? G + '14' : 'rgba(255,255,255,.03)'}"><span class="actt" style="color:${c}">${fvEsc(i.tx)}</span><button type="button" class="actb" data-act="doact" ${i.na || i.pend ? 'disabled' : ''} style="border-color:${i.on ? 'rgba(255,255,255,.35)' : sp.col};background:${i.on ? 'transparent' : sp.col + '33'};box-shadow:${i.on ? 'none' : '0 0 18px ' + sp.col + '55'}">${fvEsc(i.bt)}</button></div>`;
  }
  _doAct() {
    const sp = this._panelSpec(); const a = sp && sp.act; if (!a || !this._hass) return; const i = this._actInfo(a); if (i.pend || i.na) return; const d = fvDomain(a.e);
    let dom = 'homeassistant'; let svc = i.on ? 'turn_off' : 'turn_on'; if (d === 'button' || d === 'input_button') { dom = d; svc = 'press'; } else if (d === 'scene' || d === 'script') { dom = d; svc = 'turn_on'; }
    this._actP = { e: a.e, t: Date.now() + 1500 }; clearTimeout(this._actT); this._actT = setTimeout(() => { this._actP = null; this._patchPanel(); }, 1600);
    try { Promise.resolve(this._hass.callService(dom, svc, { entity_id: a.e })).catch(() => { this._actP = null; this._patchPanel(); }); } catch (e) { this._actP = null; }
    this._patchPanel();
  }
  _smet(e, label) { return e ? { id: 's', label: label || 'SOC', entity: e, unit: this._unit(e) || '%', dec: 0 } : null; }
  /* corrente: dall'entità se c'è, altrimenti potenza / tensione */
  _amet(a, p, v) { if (a) return { id: 'a', label: this._t('CORRENTE'), entity: a, unit: this._unit(a) || 'A' }; return p && v ? { id: 'a', label: this._t('CORRENTE'), derive: { type: 'ratio', p, v, ents: [p, v] }, unit: 'A', dec: 1 } : null; }
  _biGrid() { return { p: { c: FV_COL.rete, l: this._t('PRELIEVO DALLA RETE') }, n: { c: FV_COL.red, l: this._t('IMMISSIONE IN RETE') } }; }
  _biBat(bc) { const pos = !bc || bc.charging_positive !== false; return pos ? { p: { c: FV_COL.bat, l: this._t('IN CARICA') }, n: { c: FV_COL.red, l: this._t('IN SCARICA') } } : { p: { c: FV_COL.red, l: this._t('IN SCARICA') }, n: { c: FV_COL.bat, l: this._t('IN CARICA') } }; }
  _solMets(s) { return [this._pmet(s.entity), this._vmet(s.voltage_entity), this._amet(s.current_entity, s.entity, s.voltage_entity)]; }
  _batMets(bc) { return [this._pmet(bc.entity, { bi: this._biBat(bc) }), this._smet(bc.soc_entity)]; }
  _specVal(sp) {
    let v;
    if (sp.derive && sp.derive.type === 'sum') v = sp.derive.ents.reduce((a, e, k) => a + (this._raw(e) || 0) * ((sp.derive.w || [])[k] ?? 1), 0);
    else if (sp.derive) { const p = this._pw(sp.derive.p); const u = this._raw(sp.derive.v); v = p != null && u > 20 ? p / u : null; }
    else v = this._raw(sp.entity);
    return v == null ? null : (sp.neg ? -v : v);
  }
  _fmtv(v, s) { if (v == null) return '—'; if (s.unit === 'W') return this._fw(v); return this._f(v, s.dec === '' ? null : s.dec) + (s.unit ? ' ' + s.unit : ''); }
  _mkSpec(name, sub, col, mets) {
    mets = mets.filter(Boolean); if (!mets.length) return null;
    const m = mets.find((x) => x.id === this._met) || mets[0];
    const ents = m.derive ? m.derive.ents : [m.entity];
    const sp = { entity: m.entity || ents[0], ents, derive: m.derive || null, neg: !!m.neg, name, sub: sub || '', unit: m.unit != null ? m.unit : this._unit(m.entity || ents[0]), dec: m.dec != null ? m.dec : '', col: m.col || col, bands: null, ind: null, bi: m.bi || null, tabs: mets.length > 1 ? mets.map((x) => ({ id: x.id, label: x.label })) : [], met: m.id };
    if (m.bi) { sp.ind = { color: m.bi.n.c, thresholds: [{ value: 0, color: m.bi.p.c }] }; sp.bands = fvBands(sp.ind, m.bi.p.c); sp.col = fvColorOf(sp.ind, this._specVal(sp), m.bi.p.c); }
    return sp;
  }
  _panelSpec() {
    const s = this._sel; if (!s) return null; const c = this._config; const C = FV_COL;
    if (s.kind === 'ind') {
      const it = c.indicators[s.i]; if (!it || !it.entity) return null; const v = this._raw(it.entity); const b = fvBands(it, '#5fd0ff');
      return { entity: it.entity, ents: [it.entity], name: this._name(it), sub: '', tabs: [], unit: it.unit != null && it.unit !== '' ? it.unit : this._unit(it.entity), dec: it.decimals != null ? it.decimals : '', col: fvColorOf(it, v, '#5fd0ff'), bands: b, ind: it };
    }
    if (s.kind === 'src' && (s.i === 10 || s.i === 11)) {
      const eo = { entity: '', ents: [], derive: null, neg: false, unit: '', dec: '', bands: null, ind: null, bi: null, tabs: [], met: 'w', eo: true };
      if (s.i === 10) return Object.assign(eo, { name: this._t('MPPT · ENERGIA TOTALE'), sub: this._t('SOMMA DEGLI {0} MPPT', this._smp().length), col: C.sol });
      return Object.assign(eo, { name: this._t('BATTERIE · ENERGIA TOTALE'), sub: this._t('SOMMA DELLE 2 BATTERIE'), col: C.bat });
    }
    if (s.kind === 'src') {
      const bi = s.i === 5 ? 1 : 0; const bcfg = bi ? c.battery2 : c.battery;
      const rt = (m) => this._rtxt(this._mring(Math.max(0, this._pw(m.entity) || 0), this._wp(m)));
      if (s.i === 0) { const nm = this._smp().length > 1 ? (c.solar.name && c.solar.name !== this._t('Solare') ? c.solar.name : 'MPPT 1') : (c.solar.name || this._t('Solare')); return this._mkSpec(nm, (this._smp().length > 1 ? this._t('INGRESSO SOLARE') : (c.solar.sub || this._t('INGRESSO SOLARE'))) + rt(c.solar), C.sol, this._solMets(c.solar)); }
      if (s.i >= 7 && s.i <= 9) { const mk = { 7: 'mppt2', 8: 'mppt3', 9: 'mppt4' }[s.i]; return this._mkSpec(c.solar[mk].name || 'MPPT ' + (s.i - 5), this._t('INGRESSO SOLARE') + rt(c.solar[mk]), C.sol, this._solMets(c.solar[mk])); }
      if (s.i === 1) return this._mkSpec(c.grid.name || 'Rete', this._flowData().volt != null ? this._f(this._flowData().volt) + ' ' + this._flowData().vu : '', C.rete, [this._pmet(c.grid.entity, { bi: this._biGrid(), neg: c.grid.import_positive === false }), this._vmet(c.grid.voltage_entity)]);
      if (s.i === 3) return this._mkSpec(c.home.name || 'Casa', '', C.casa, [this._pmet(c.home.entity)]);
      if (s.i === 2 || s.i === 5) return this._mkSpec(this._batName(bi), '', C.bat, this._batMets(bcfg));
      return null;
    }
    if (s.kind === 'load') {
      const l = c.loads[s.i]; if (!l || !l.entity) return null;
      const sp = this._mkSpec(this._name(l), l.sub || '', C.ind, [this._pmet(l.entity), ...this._socMets(l)]); if (sp) sp.act = this._actOf(l); return sp;
    }
    if (s.kind === 'upl') { const u = this._upsOf(c); const l = u && u.loads[s.i]; if (!l || !l.entity) return null; const sp = this._mkSpec(this._name(l), (u.name || this._t('UPS')).toUpperCase(), C.ups, [this._pmet(l.entity), ...this._socMets(l)]); if (sp) sp.act = this._actOf(l); return sp; }
    if (s.kind === 'su') { const u = this._upsOf(c); if (!u) return null; const ents = u.loads.map((l) => l.entity).filter(Boolean); const w = u.entity ? this._pmet(u.entity) : (ents.length ? { id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents }, unit: this._unit(ents[0]) || 'W' } : null); return this._mkSpec(u.name || this._t('UPS'), this._t('USCITA UPS (BACKUP)'), C.ups, [w]); }
    if (s.kind === 'mx') return this._mxSpec(s.key);
    if (s.kind === 'tr') return this._trSpec(s.key);
    if (s.kind === 'tp') return this._tpSpec(s.key);
    if (s.kind === 'sub') { const par = this._subParent(s.key); if (!par) return null; const x = this._subs(par.l)[s.i]; if (!x) return null; const sp = this._mkSpec(this._name(par.l) + ' · ' + x.name, 'SOTTOCARICO', C.ind, [this._pmet(x.entity)]); if (sp) sp.act = x.act; return sp; }
    return null;
  }
  _mxSpec(key) {
    const c = this._config; const C = FV_COL; const p = String(key).split('-'); const t = p[0]; const i = +p[1]; const iv = c.inverters[i];
    if (t === 'r') {
      const ents = c.inverters.map((v) => v.phase && v.phase.entity).filter(Boolean); const neg = c.grid.import_positive === false;
      const w = c.grid.entity ? this._pmet(c.grid.entity, { bi: this._biGrid(), neg }) : (ents.length ? { id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents }, unit: this._unit(ents[0]) || 'W', bi: this._biGrid() } : null);
      return this._mkSpec(c.grid.name || this._t('Rete Enel'), c.inverters.length === 3 ? this._t('TRIFASE') : '', C.rete, [w]);
    }
    if (t === 's') { const ents = [].concat(...c.inverters.map((v) => this._mppts(v).map((m) => m.entity))); if (!ents.length) return null; return this._mkSpec(this._t('Solare'), this._t('TOTALE · {0} MPPT', ents.length), C.sol, [{ id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents }, unit: this._unit(ents[0]) || 'W' }]); }
    if (!iv) return null; const ivn = iv.name || this._t('Inverter {0}', i + 1);
    if (t === 'f') { const ph = iv.phase || {}; return this._mkSpec(ph.name || this._t('Fase L{0}', i + 1), ivn, C.rete, [this._pmet(ph.entity, { bi: this._biGrid(), neg: ph.import_positive === false }), this._vmet(ph.voltage_entity)]); }
    if (t === 'm') { const j = +p[2]; const m = this._mppts(iv)[j]; if (!m) return null; return this._mkSpec(m.name || 'MPPT ' + (j + 1), ivn + ' · ' + this._t('INGRESSO SOLARE') + this._rtxt(this._mring(Math.max(0, this._pw(m.entity) || 0), this._wp(m))), C.sol, this._solMets(m)); }
    if (t === 'c') { const h = iv.home || {}; return this._mkSpec(h.name || this._t('Casa {0}', i + 1), ivn, C.casa, [this._pmet(h.entity)]); }
    if (t === 'b') { const b = iv.battery || {}; return this._mkSpec(b.name || this._t('Batteria {0}', i + 1), ivn, C.bat, this._batMets(b)); }
    if (t === 'l') { const l = (iv.loads || [])[+p[2]]; if (!l || !l.entity) return null; const sp = this._mkSpec(this._name(l), ivn + (l.sub ? ' · ' + l.sub : ''), C.ind, [this._pmet(l.entity), ...this._socMets(l)]); if (sp) sp.act = this._actOf(l); return sp; }
    if (t === 'u') { const u = this._upsOf(iv); if (!u) return null; const ents = u.loads.map((l) => l.entity).filter(Boolean); const w = u.entity ? this._pmet(u.entity) : (ents.length ? { id: 'w', label: this._t('POTENZA'), derive: { type: 'sum', ents }, unit: this._unit(ents[0]) || 'W' } : null); return this._mkSpec(u.name || this._t('UPS {0}', i + 1), ivn + ' · ' + this._t('USCITA UPS (BACKUP)'), C.ups, [w]); }
    if (t === 'ul') { const u = this._upsOf(iv); const l = u && u.loads[+p[2]]; if (!l || !l.entity) return null; const sp = this._mkSpec(this._name(l), (u.name || this._t('UPS {0}', i + 1)).toUpperCase() + ' · ' + ivn, C.ups, [this._pmet(l.entity), ...this._socMets(l)]); if (sp) sp.act = this._actOf(l); return sp; }
    return null;
  }
  /* popup dei carichi trifase, di un carico trifase o del totale dei carichi (diviso per fase): grafico totale, 3 grafici piccoli, dettaglio di una fase */
  _tpSpec(key) {
    const c = this._config; const t = c.three_phase || {}; const d = c.mode === 'tri' ? this._triData() : this._multiData(); const T = d.t3; const pe = (o) => this._t3Pe(o); const h3 = (o) => this._t3Has3(o);
    const def = (ents, w) => { const k = ents.map((e, j) => [e, w ? w[j] : 1]).filter((x) => x[0]); return k.length ? { derive: { type: 'sum', ents: k.map((x) => x[0]), w: k.map((x) => x[1]) } } : null; };
    const cat = (...ds) => { const a = ds.filter(Boolean); return a.length ? { derive: { type: 'sum', ents: [].concat(...a.map((x) => x.derive.ents)), w: [].concat(...a.map((x) => x.derive.w)) } } : null; };
    /* energia: contatori di fase (hanno la precedenza), contatore totale (anche ripartito per fase), oppure stima dalla potenza */
    const enOf = (o, sdef) => { const ep = [o.energy_l1_entity, o.energy_l2_entity, o.energy_l3_entity]; if (ep.every(Boolean)) return { parts: [{ ids: ep }], tag: 'CONTATORI L1 + L2 + L3' }; if (o.energy_entity) return { parts: [{ ids: [o.energy_entity] }], tag: 'DA CONTATORE' }; return { parts: [{ est: sdef }], tag: 'STIMATA DALLA POTENZA' }; };
    const enPhOf = (o, i, pdef, tdef) => { const e = [o.energy_l1_entity, o.energy_l2_entity, o.energy_l3_entity][i]; if (e) return { parts: [{ ids: [e] }], tag: 'DA CONTATORE' }; if (o.energy_entity && pdef && tdef) return { parts: [{ ratio: { ids: [o.energy_entity], num: pdef, den: tdef } }], tag: 'RICAVATA DAL CONTATORE TOTALE' }; return { parts: [{ est: pdef }], tag: 'STIMATA DALLA POTENZA' }; };
    let r = null;
    if (key === 'hub' || key.indexOf('l-') === 0) {
      if (!T.show) return null; let o; let tot; let phases = null; let note = ''; let phNow; let lv; let kick; let src; let phSub;
      if (key === 'hub') {
        o = t; kick = this._t('CARICHI TRIFASE'); lv = T.tot; phNow = T.ph;
        if (T.md === 'ph') { tot = def(pe(t)); phases = pe(t).map((e) => def([e])); src = this._t('SOMMA DEI 3 SENSORI L1 + L2 + L3'); }
        else if (T.md === 'tot') { tot = def([t.entity]); src = this._t('SENSORE TOTALE'); note = this._t('Grafico per fase non disponibile: imposta i 3 sensori di potenza L1 · L2 · L3 dei carichi trifase per vederlo.'); }
        else { tot = cat(...T.loads.map((x) => (h3(x.l) ? def(pe(x.l)) : def([x.l.entity])))); src = this._t('SOMMA DEI CARICHI INSERITI'); if (T.loads.every((x) => h3(x.l))) phases = [0, 1, 2].map((i) => def(T.loads.map((x) => pe(x.l)[i]))); else note = this._t('Grafico per fase non disponibile: imposta i 3 sensori di potenza L1 · L2 · L3 dei carichi trifase per vederlo.'); }
        phSub = [0, 1, 2].map((i) => this._phLab(i) + (T.md === 'ph' ? ' · ' + pe(t)[i] : ''));
      } else {
        const x = T.loads.find((q) => q.j === +key.slice(2)); if (!x) return null; o = x.l; kick = this._t('CARICO TRIFASE') + ' · ' + this._name(o, this._t('Carico trifase')).toUpperCase(); lv = x.w; phNow = x.ph;
        if (h3(o)) { tot = def(pe(o)); phases = pe(o).map((e) => def([e])); src = this._t('SENSORI L1 · L2 · L3 DEL CARICO'); } else { tot = def([o.entity]); src = this._t('SOLO SENSORE TOTALE · FASI STIMATE'); note = this._t('Grafici per fase non disponibili: imposta i sensori di potenza L1 · L2 · L3 di questo carico per vederli.'); }
        phSub = [0, 1, 2].map((i) => this._phLab(i) + (h3(o) ? ' · ' + pe(o)[i] : ''));
      }
      r = { kick, src, lv, phNow, tot, phases, note, phSub, phk: key === 'hub' ? this._t('CARICHI TRIFASE') : this._name(o, this._t('Carico trifase')).toUpperCase(), en: enOf(o, tot), enPh: phases ? [0, 1, 2].map((i) => enPhOf(o, i, phases[i], tot)) : null };
    } else if (key === 'home') {
      /* totale dei carichi = case (o zone) + uscite UPS + carichi trifase; ogni fase = casa + UPS + quota trifase di quella fase */
      const tri = (i) => { if (!T.show) return null; if (T.md === 'ph') return def([pe(t)[i]]); if (T.md === 'tot') return def([t.entity], [1 / 3]); return cat(...T.loads.map((x) => (h3(x.l) ? def([pe(x.l)[i]]) : def([x.l.entity], [1 / 3])))); };
      const HO = this._homes3(); const homes = HO.map((h) => h.entity || ''); const ups = HO.map((h) => (h.ups && h.ups.entity) || ''); const anyU = HO.some((h) => h.ups); const TRI = c.mode === 'tri';
      const all = homes.every(Boolean) && HO.every((h, i) => !h.ups || ups[i]);
      const phases = all ? [0, 1, 2].map((i) => cat(def([homes[i]]), ups[i] ? def([ups[i]]) : null)) : null; const tot = all ? cat(...phases) : cat(def(homes.filter(Boolean)), def(ups.filter(Boolean)), ...[0, 1, 2].map((i) => (homes[i] ? null : tri(i))));
      const triEn = (i) => { if (!T.show) return null; const o = t; const e = [o.energy_l1_entity, o.energy_l2_entity, o.energy_l3_entity]; if (e.every(Boolean)) return i == null ? { ids: e } : { ids: [e[i]] }; if (o.energy_entity) return i == null ? { ids: [o.energy_entity] } : { ratio: { ids: [o.energy_entity], num: tri(i), den: tri(0) && cat(tri(0), tri(1), tri(2)) } }; return { est: i == null ? cat(tri(0), tri(1), tri(2)) : tri(i) }; };
      const hEn = (i) => { const h = HO[i]; return h.energy_entity ? { ids: [h.energy_entity] } : homes[i] ? { est: def([homes[i]]) } : null; };
      const uEn = (i) => { const u = HO[i].ups; if (!u) return null; return u.energy_entity ? { ids: [u.energy_entity] } : u.entity ? { est: def([u.entity]) } : null; };
      const tagOf = (parts, ok) => (parts.some((q) => q.est) ? (parts.every((q) => q.est) ? 'STIMATA DALLA POTENZA' : 'IN PARTE STIMATA DALLA POTENZA') : parts.some((q) => q.ratio) ? 'CONTATORE CASA + 3F RICAVATA DAL TOTALE' : ok);
      const noH = [0, 1, 2].filter((i) => !hEn(i)); const totParts = [0, 1, 2].map(hEn).concat([0, 1, 2].map(uEn)).filter(Boolean).concat(T.show && noH.length ? (noH.length === 3 ? [triEn(null)] : noH.map((i) => triEn(i))) : []); const phParts = [0, 1, 2].map((i) => [hEn(i), uEn(i)].filter(Boolean).concat(T.show && !hEn(i) ? [triEn(i)] : []));
      const src = TRI ? this._t('PER FASE: ZONA 1 · ZONA 2 · ZONA 3') : anyU ? this._t('PER FASE: CASA + UPS DI OGNI INVERTER') : this._t('PER FASE: CASA 1 · CASA 2 · CASA 3');
      r = { kick: this._t('CARICHI · TOTALE'), src, lv: d.home, phNow: this._phNow3(d), tot, phases, note: all ? '' : TRI ? this._t('Per i grafici per fase servono i sensori di tutte e 3 le zone.') : this._t('Per i grafici per fase servono i sensori Casa di tutti e 3 gli inverter.') + (anyU ? ' ' + this._t('Con l’uscita UPS serve anche il suo sensore.') : ''),
        phSub: HO.map((h, i) => String(h.name).toUpperCase() + (h.ups ? ' + ' + this._t('UPS').toUpperCase() : '') + (T.show && !homes[i] ? ' + ' + this._t('QUOTA CARICHI 3F SU L{0}', i + 1) : '')), phk: this._t('CARICHI'),
        en: totParts.length ? { parts: totParts, tag: tagOf(totParts, T.show && noH.length ? 'CONTATORI CASE + CARICHI 3F' : 'CONTATORI DELLE 3 CASE') } : null, enPh: phases ? phParts.map((q, i) => ({ parts: q, arg: i + 1, tag: tagOf(q, T.show && !hEn(i) ? 'CONTATORE CASA {0} + CONTATORE 3F L{0}' : 'CONTATORE CASA {0}') })) : null };
    } else if (key === 'tout') {
      /* inverter trifase: uscita totale e per fase (sensori di uscita L1 · L2 · L3; senza sensori di fase vale come i carichi) */
      const op = (c.tri || {}).output || {}; const ope = [1, 2, 3].map((k) => op['l' + k + '_entity']);
      if (!ope.every(Boolean) && !op.entity) return this._tpSpec('home');
      const phases = ope.every(Boolean) ? ope.map((e) => def([e])) : null; const tot = op.entity ? def([op.entity]) : cat(...phases);
      r = { kick: this._t('INVERTER TRIFASE · USCITA'), src: phases ? this._t('SENSORI DI USCITA L1 · L2 · L3') : this._t('SENSORE DI USCITA TOTALE'), lv: d.out, phNow: d.outPh, tot, phases, note: phases ? '' : this._t('Grafico per fase non disponibile: imposta i 3 sensori di uscita L1 · L2 · L3 dell\'inverter per vederlo.'),
        phSub: [0, 1, 2].map((i) => this._t('USCITA L{0}', i + 1)), phk: this._t('USCITA'), en: null, enPh: null };
    }
    if (!r || !r.tot) return null;
    const ents = r.tot.derive.ents;
    return Object.assign(r, { tp: true, key, entity: ents[0], ents, derive: r.tot.derive, neg: false, name: r.kick, sub: r.src, unit: 'W', dec: '', col: FV_COL.ind, bands: null, ind: null, bi: null, tabs: [], met: 'w' });
  }
  _phLab(i) { const c = this._config; if (c.mode === 'tri') return this._t('FASE L{0}', i + 1); return ((c.inverters[i] && c.inverters[i].name) || this._t('INVERTER {0}', i + 1)).toUpperCase(); }
  /* le 3 "case" per fase: in multi inverter la casa di ogni inverter (con la sua uscita UPS), nell'inverter trifase le 3 zone */
  _homes3() {
    const c = this._config;
    if (c.mode === 'tri') return this._triZones().map((z, i) => ({ entity: z.entity || '', energy_entity: z.energy_entity || '', name: z.name || this._t('Zona {0}', i + 1), ups: null }));
    return [0, 1, 2].map((i) => { const v = c.inverters[i] || {}; const h = v.home || {}; return { entity: h.entity || '', energy_entity: h.energy_entity || '', name: h.name || this._t('Casa {0}', i + 1), ups: this._upsOf(v) }; });
  }
  _phNow3(d) { if (this._config.mode === 'tri') return d.zones.map((z) => z.w); return d.inv.map((v) => v.out + v.upw); }
  _tdSpec() {
    const b = this._panelSpec(); const i = this._tpf; if (!b || !b.tp || i == null || !b.phases || !b.phases[i]) return null; const ents = b.phases[i].derive.ents;
    return { tp: true, td: true, entity: ents[0], ents, derive: b.phases[i].derive, neg: false, name: b.phk + ' · ' + this._t('FASE L{0}', i + 1), kick: b.phk + ' · ' + this._t('FASE L{0}', i + 1), sub: b.phSub[i], lv: b.phNow[i], unit: 'W', dec: '', col: FV_PC[i], bands: null, ind: null, bi: null, tabs: [], met: 'w', en: b.enPh && b.enPh[i] };
  }
  /* energia nel periodo del grafico: contatori (statistiche del recorder, variazione oraria), contatore ripartito in base alle potenze, oppure integrale della potenza */
  _erNeed(id, rg) {
    if (!id || !this._hass) return; this._erc = this._erc || {}; this._erl = this._erl || {}; const k = id + '|' + rg; const e = this._erc[k]; if ((e && Date.now() - e.ts < 300000) || this._erl[k]) return; this._erl[k] = true;
    const t1 = Date.now(); const t0 = t1 - FV_RANGES[rg].ms;
    const q = { type: 'recorder/statistics_during_period', start_time: new Date(t0).toISOString(), end_time: new Date(t1).toISOString(), statistic_ids: [id], period: 'hour', types: ['change', 'sum'], units: { energy: 'kWh' } };
    const go = (qq) => this._hass.callWS(qq);
    go(q).catch(() => { delete q.units; return go(q); }).then((res) => {
      const arr = (res && res[id]) || []; let v = 0; let ps = null; let any = false;
      arr.forEach((x) => { let ch = x.change; if ((ch == null || isNaN(ch)) && x.sum != null && ps != null) ch = x.sum - ps; if (x.sum != null) ps = x.sum; if (ch == null || isNaN(ch)) return; v += Math.max(0, ch); any = true; });
      this._erc[k] = { v: any ? v : null, ts: Date.now() };
    }).catch(() => { this._erc[k] = { v: null, ts: Date.now(), err: true }; }).then(() => { delete this._erl[k]; this._paint('p'); this._paint('q'); });
  }
  _integ(def, rg) {
    if (!def) return null; const r = this._series(def, rg); if (!r.c) return null; const a = r.pts; if (!a.length) return 0; const k = this._unit(def.derive.ents[0]) === 'kW' ? 1000 : 1; let wh = 0;
    for (let j = 0; j < a.length; j++) { const t2 = j + 1 < a.length ? a[j + 1][0] : r.c.t1; if (a[j][1] != null) wh += Math.max(0, a[j][1]) * k * (t2 - a[j][0]) / 3.6e6; }
    return wh / 1000;
  }
  _tpEn(en, rg) {
    if (!en) return null; let v = 0; let wait = false; this._erc = this._erc || {}; const cnt = (ids) => { let x = 0; ids.forEach((id) => { const e = this._erc[id + '|' + rg]; if (!e) { wait = true; return; } x += e.v || 0; }); return x; };
    en.parts.forEach((q) => {
      if (q.ids) v += cnt(q.ids);
      else if (q.ratio) { const tv = cnt(q.ratio.ids); const a = this._integ(q.ratio.num, rg); const b = this._integ(q.ratio.den, rg); if (a == null || b == null) wait = true; else v += b > 0 ? tv * a / b : 0; }
      else { const x = this._integ(q.est, rg); if (x == null) wait = true; else v += x; }
    });
    const est = /STIMAT/.test(en.tag); return { v: wait ? null : v, tag: this._t(en.tag, en.arg), col: est ? '#ffd24a' : '#34d399' };
  }
  _tpNeed(sp) {
    if (!sp || !sp.tp) return; const rg = this._prng; const need = (d) => d && d.derive.ents.forEach((e) => this._need(e, rg));
    (sp.phases || []).forEach(need);
    [sp.en].concat(sp.enPh || []).forEach((en) => en && en.parts.forEach((q) => { if (q.ids) q.ids.forEach((id) => this._erNeed(id, rg)); if (q.ratio) { q.ratio.ids.forEach((id) => this._erNeed(id, rg)); need(q.ratio.num); need(q.ratio.den); } if (q.est) need(q.est); }));
  }
  _renderTd() {
    const pop = this._$('tdpop'); const body = this._$('tdbody'); if (!pop || !body) return; const sp = this._tdSpec();
    if (!sp) { this._popOn(pop, false); this._cm.q = null; clearTimeout(this._tdt); this._tdt = setTimeout(() => { if (!pop.classList.contains('on')) body.innerHTML = ''; }, 520); return; }
    const rg = (r) => `<button type="button" class="pill ${this._prng === r ? 'on' : ''}" data-act="range" data-t="p" data-r="${r}">${this._t(FV_RANGES[r].label).replace(' ', '')}</button>`;
    body.innerHTML = `<div class="pnl" style="margin:0;border-color:${sp.col}aa;background:linear-gradient(180deg,${sp.col}14,rgba(8,12,20,.6));box-shadow:0 0 30px ${sp.col}22">
      <div class="ph"><div style="display:flex;flex-direction:column;gap:2px"><span class="pl" style="color:${sp.col}">${fvEsc(sp.kick)}</span><span class="tip0">${fvEsc(sp.sub)}</span><span class="pv" data-live="1" style="color:${sp.col}"></span></div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><div class="pills">${rg('24h')}${rg('7g')}</div><button type="button" class="pill" data-act="tdclose">‹ ${this._t('INDIETRO')}</button></div></div>
      <div class="plotw"><div class="yax" id="qy" style="height:170px"></div><div class="pc"><div class="cplot" id="qp" data-k="q" style="height:170px"></div><div class="xl" id="qx"></div></div></div><div class="stats" id="qst"></div></div>`;
    this._patchTd(); this._popOn(pop, true); this._paint('q');
  }
  _patchTd() { const body = this._$('tdbody'); const sp = this._tdSpec(); if (!body || !sp) return; const lv = body.querySelector('[data-live]'); if (lv) lv.textContent = this._fw(sp.lv); }
  _panelHost() { const s = this._sel; return this._$(s && s.kind !== 'ind' ? 'cpanel' : 'panel'); }
  _renderPanel() {
    const el = this._panelHost(); if (!el) return; const sp = this._panelSpec();
    if (!sp) { el.innerHTML = ''; return; }
    const rg = (r) => `<button type="button" class="pill ${this._prng === r ? 'on' : ''}" data-act="range" data-t="p" data-r="${r}">${this._t(FV_RANGES[r].label).replace(' ', '')}</button>`;
    const thl = !sp.bi && sp.bands && sp.bands.on ? `<div class="thl"><span style="letter-spacing:.14em;color:rgba(255,255,255,.5)">${this._t('SOGLIE')}</span><span><i style="background:${sp.bands.base}"></i>&lt; ${fvEsc(this._f(sp.bands.rows[0].f))}</span>${sp.bands.rows.map((r) => `<span><i style="background:${r.c}"></i>≥ ${fvEsc(this._f(r.f))}${sp.unit ? ' ' + fvEsc(sp.unit) : ''}</span>`).join('')}</div>` : '';
    const tabs = sp.tabs.length ? `<div class="pills" style="align-self:flex-start;flex-wrap:wrap">${sp.tabs.map((t) => `<button type="button" class="pill ${sp.met === t.id ? 'on' : ''}" data-act="met" data-m="${t.id}">${fvEsc(t.label)}</button>`).join('')}</div>` : '';
    const bil = sp.bi ? `<div class="bil"><span style="color:${sp.bi.p.c}">▲ ${fvEsc(sp.bi.p.l)}</span><span style="color:${sp.bi.n.c}">▼ ${fvEsc(sp.bi.n.l)}</span></div>` : '';
    if (sp.tp) {
      const chips = sp.phases ? `<div class="t3k">${sp.phNow.map((v, i) => `<span class="mono" style="border-color:${FV_PC[i]}88;background:${FV_PC[i]}18;color:${FV_PC[i]}">L${i + 1} · <b data-t3n="${i}">${fvEsc(this._fw(v))}</b></span>`).join('')}</div>` : '';
      const minis = sp.phases ? `<div class="t3ms">${[0, 1, 2].map((i) => `<button type="button" class="t3m" data-act="tpf" data-i="${i}" aria-label="${fvEsc(this._t('Dettaglio fase L{0}', i + 1))}" style="border-color:${FV_PC[i]}55"><span class="mono" style="color:${FV_PC[i]}">L${i + 1} · <b data-t3n="${i}">${fvEsc(this._fw(sp.phNow[i]))}</b> ›</span><span class="t3mp" id="t3mp${i}"></span></button>`).join('')}</div>` : '';
      el.innerHTML = `<div class="pnl" style="border-color:${sp.col}77;background:linear-gradient(180deg,${sp.col}14,rgba(8,12,20,.6));box-shadow:0 0 30px ${sp.col}22">
      <div class="ph"><div style="display:flex;flex-direction:column;gap:2px"><span class="pl" style="color:${sp.col}">${fvEsc(sp.kick)}</span><span class="tip0">${fvEsc(sp.src)}</span>${this._updHtml(sp)}<span class="pv" data-live="1" style="color:#fff"></span></div>
      <div style="display:flex;align-items:center;gap:8px"><div class="pills">${rg('24h')}${rg('7g')}</div><button type="button" class="xb" data-act="close" aria-label="${this._t('Chiudi storico')}">${fvIcon('x', '#fff', 16, 2)}</button></div></div>
      ${chips}<span class="t3ct mono">${this._t('POTENZA TOTALE')}</span><div class="plotw"><div class="yax" id="py" style="height:170px"></div><div class="pc"><div class="cplot" id="pp" data-k="p" style="height:170px"></div><div class="xl" id="px"></div></div></div>
      ${minis}${sp.note ? `<div class="t3no">${fvEsc(sp.note)}</div>` : ''}<div class="stats" id="pst"></div></div>`;
      this._patchPanel(); this._paint('p'); this._tpNeed(sp); if (this._tpf != null) this._renderTd(); return;
    }
    if (sp.eo) {
      el.innerHTML = `<div class="pnl" style="border-color:${sp.col}77;background:linear-gradient(180deg,${sp.col}14,rgba(8,12,20,.6));box-shadow:0 0 30px ${sp.col}22">
      <div class="ph"><div style="display:flex;flex-direction:column;gap:2px"><span class="pl">${fvEsc(sp.name.toUpperCase())}</span><span class="tip0">${fvEsc(sp.sub)}</span>${this._updHtml(sp)}</div>
      <div style="display:flex;align-items:center;gap:8px"><button type="button" class="xb" data-act="close" aria-label="${this._t('Chiudi storico')}">${fvIcon('x', '#fff', 16, 2)}</button></div></div>
      ${this._enCfg() ? '<div class="enb" id="enb"></div>' : ''}</div>`;
      this._patchPanel(); this._renderEn(); this._enLoad(); return;
    }
    el.innerHTML = `<div class="pnl" style="border-color:${sp.col}77;background:linear-gradient(180deg,${sp.col}14,rgba(8,12,20,.6));box-shadow:0 0 30px ${sp.col}22">
      <div class="ph"><div style="display:flex;flex-direction:column;gap:2px"><span class="pl">${fvEsc(sp.name.toUpperCase())}</span> ${sp.sub ? `<span class="tip0">${fvEsc(sp.sub)}</span>` : ''}${this._updHtml(sp)}<span class="pv" data-live="1" style="color:${sp.col}"></span></div>
      <div style="display:flex;align-items:center;gap:8px"><div class="pills">${rg('24h')}${rg('7g')}</div><button type="button" class="xb" data-act="close" aria-label="${this._t('Chiudi storico')}">${fvIcon('x', '#fff', 16, 2)}</button></div></div>
      ${tabs}${this._actHtml(sp)}${bil}<div class="plotw"><div class="yax" id="py" style="height:170px"></div><div class="pc"><div class="cplot" id="pp" data-k="p" style="height:170px"></div><div class="xl" id="px"></div></div></div>${thl}<div class="stats" id="pst"></div>${this._enCfg() ? '<div class="enb" id="enb"></div>' : ''}</div>`;
    this._patchPanel(); this._paint('p'); this._renderEn(); this._enLoad();
  }
  _patchPanel() {
    const sp = this._panelSpec(); const inl = this._$('panel'); const mod = this._$('cpanel'); const pop = this._$('cpop'); if (!inl || !mod) return;
    const useMod = !!(sp && this._sel && this._sel.kind !== 'ind'); const el = useMod ? mod : inl; const other = useMod ? inl : mod;
    if (other.innerHTML) { if (other === mod) { clearTimeout(this._ct); this._ct = setTimeout(() => { if (!(pop && pop.classList.contains('on'))) mod.innerHTML = ''; }, 520); } else other.innerHTML = ''; } this._popOn(pop, useMod);
    if (!sp) { if (el.innerHTML) el.innerHTML = ''; this._pkey = null; return; }
    const key = JSON.stringify(this._sel) + this._prng + this._met + sp.col;
    if (this._pkey !== key) { this._pkey = key; this._renderPanel(); return; }
    if (useMod) { const sh = pop && pop.querySelector('.sheet'); if (sh) { sh.style.borderColor = sp.col + '80'; sh.style.boxShadow = '0 0 50px ' + sp.col + '33'; } }
    const ue = el.querySelector('.upd'); if (ue) { const uh = this._updHtml(sp); if (uh && ue.outerHTML !== uh) ue.outerHTML = uh; }
    const ar = el.querySelector('.actr'); if (ar && sp.act) { const h = this._actHtml(sp); if (this._actH !== h) { this._actH = h; ar.outerHTML = h; } } else this._actH = null;
    const lv = el.querySelector('[data-live]'); if (!lv) return; const v = sp.lv != null ? sp.lv : this._specVal(sp);
    lv.textContent = this._fmtv(v, sp); lv.style.color = sp.tp ? '#fff' : sp.col;
    if (sp.tp) { el.querySelectorAll('[data-t3n]').forEach((b) => { b.textContent = this._fw(sp.phNow[+b.dataset.t3n]); }); this._patchTd(); }
  }

  /* ---------- energia per periodo (contatori in kWh, statistiche del recorder) ---------- */
  _enCfg() {
    const s = this._sel; if (!s) return null; const c = this._config; let o = null;
    const gr = (g) => ({ a: (g || {}).energy_entity, b: (g || {}).energy_out_entity, mode: 'grid' });
    const bt = (b) => ({ a: (b || {}).energy_in_entity, b: (b || {}).energy_out_entity, mode: 'bat' });
    const one = (x, m) => ({ a: x && x.energy_entity, b: '', mode: m });
    if (s.kind === 'load') o = one(c.loads[s.i], 'cons');
    else if (s.kind === 'upl') { const u = this._upsOf(c); o = one(u && u.loads[s.i], 'cons'); }
    else if (s.kind === 'su') o = one(this._upsOf(c), 'cons');
    else if (s.kind === 'src') {
      if (s.i === 10) o = { a: c.solar.energy_total_entity, b: '', mode: 'prod' };
      else if (s.i === 11) o = { a: c.battery.energy_total_in_entity, b: c.battery.energy_total_out_entity, mode: 'bat' };
      else if (s.i === 0) o = one(c.solar, 'prod'); else if (s.i >= 7 && s.i <= 9) o = one(c.solar[{ 7: 'mppt2', 8: 'mppt3', 9: 'mppt4' }[s.i]], 'prod');
      else if (s.i === 1) o = gr(c.grid); else if (s.i === 3) o = one(c.home, 'cons'); else if (s.i === 2) o = bt(c.battery); else if (s.i === 5) o = bt(c.battery2);
    } else if (s.kind === 'tr') {
      const p = String(s.key).split('-'); const z = this._triZones()[+p[1]];
      if (p[0] === 'g') o = gr(c.grid); else if (p[0] === 'z') o = one(z, 'cons'); else if (p[0] === 'l') o = one(z && z.loads[+p[2]], 'cons');
    } else if (s.kind === 'mx') {
      const p = String(s.key).split('-'); const t = p[0]; const iv = c.inverters[+p[1]];
      if (t === 'r') o = gr(c.grid);
      else if (iv) { const u = this._upsOf(iv); if (t === 'f') o = gr(iv.phase); else if (t === 'm') o = one(this._mppts(iv)[+p[2]], 'prod'); else if (t === 'c') o = one(iv.home, 'cons'); else if (t === 'b') o = bt(iv.battery); else if (t === 'l') o = one((iv.loads || [])[+p[2]], 'cons'); else if (t === 'u') o = one(u, 'cons'); else if (t === 'ul') o = one(u && u.loads[+p[2]], 'cons'); }
    }
    if (!o || (!o.a && !o.b)) return null; if (o.mode === 'grid' && !o.a) return null;
    return o;
  }
  _enDay() { const t = new Date(); t.setHours(0, 0, 0, 0); let d = this._ed ? new Date(this._ed + 'T00:00:00') : new Date(t); if (isNaN(d) || d > t) d = new Date(t); return { d, t }; }
  _enIso(x) { return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
  _enR(p, d) {
    let s; let e;
    if (p === 'd') { s = new Date(d); e = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); }
    else if (p === 'w') { s = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)); e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7); }
    else if (p === 'm') { s = new Date(d.getFullYear(), d.getMonth(), 1); e = new Date(d.getFullYear(), d.getMonth() + 1, 1); }
    else { s = new Date(d.getFullYear(), 0, 1); e = new Date(d.getFullYear() + 1, 0, 1); }
    return { s, e };
  }
  _enSh(p, d, n) {
    if (p === 'd') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    if (p === 'w') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * n);
    if (p === 'm') { const x = new Date(d.getFullYear(), d.getMonth() + n, 1); return new Date(x.getFullYear(), x.getMonth(), Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate())); }
    return new Date(d.getFullYear() + n, d.getMonth(), Math.min(d.getDate(), 28));
  }
  _enN(p, s) { return p === 'd' ? 24 : p === 'w' ? 7 : p === 'm' ? new Date(s.getFullYear(), s.getMonth() + 1, 0).getDate() : 12; }
  _enBS(p, s, j) { return p === 'd' ? new Date(s.getFullYear(), s.getMonth(), s.getDate(), j) : p === 'y' ? new Date(s.getFullYear(), j, 1) : new Date(s.getFullYear(), s.getMonth(), s.getDate() + j); }
  async _enFetch(id, p, r) {
    const PER = { d: 'hour', w: 'day', m: 'day', y: 'month' }; const n = this._enN(p, r.s);
    const q = { type: 'recorder/statistics_during_period', start_time: r.s.toISOString(), end_time: r.e.toISOString(), statistic_ids: [id], period: PER[p], types: ['change', 'sum'], units: { energy: 'kWh' } };
    let res; try { res = await this._hass.callWS(q); } catch (e) { delete q.units; res = await this._hass.callWS(q); }
    const arr = (res && res[id]) || []; const vals = new Array(n).fill(null); let ps = null; let any = false;
    arr.forEach((x) => {
      const t = typeof x.start === 'number' ? x.start : Date.parse(x.start); let v = x.change; if ((v == null || isNaN(v)) && x.sum != null && ps != null) v = x.sum - ps; if (x.sum != null) ps = x.sum; if (v == null || isNaN(v)) return;
      const dt = new Date(t); let j; if (p === 'd') j = dt.getHours(); else if (p === 'y') j = dt.getMonth(); else j = Math.round((new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()) - r.s) / 864e5);
      if (j < 0 || j >= n) return; vals[j] = (vals[j] || 0) + Math.max(0, v); any = true;
    });
    return { vals, any, ts: Date.now() };
  }
  _enLoad(force) {
    const cf = this._enCfg(); if (!cf || !this._hass) return; const p = this._ep; const { d } = this._enDay(); const r = this._enR(p, d); const pr = this._enR(p, this._enSh(p, d, -1)); const jobs = []; const now = Date.now();
    [cf.a, cf.b].filter(Boolean).forEach((id) => [r, pr].forEach((rg) => {
      const k = id + '|' + p + '|' + rg.s.getTime(); const e = this._ec[k]; const live = rg.e.getTime() > now;
      if (e && !(live && (force || now - e.ts > 120000))) return; if (this._el[k]) return; this._el[k] = true;
      jobs.push(this._enFetch(id, p, rg).then((x) => { this._ec[k] = x; }).catch(() => { this._ec[k] = { vals: new Array(this._enN(p, rg.s)).fill(null), any: false, ts: now, err: true }; }).then(() => { delete this._el[k]; }));
    }));
    if (jobs.length) Promise.all(jobs).then(() => this._renderEn());
  }
  _renderEn() {
    const el = this._$('enb'); if (!el) return; const cf = this._enCfg(); if (!cf) { el.innerHTML = ''; return; }
    const sp = this._panelSpec(); const col = sp ? sp.col : '#5fd0ff'; const p = this._ep; const { d, t } = this._enDay(); const r = this._enR(p, d); const pr = this._enR(p, this._enSh(p, d, -1));
    const n = this._enN(p, r.s); const now = Date.now(); const L = this._lang(); const pad = (x) => String(x).padStart(2, '0');
    const get = (id, rg) => (id ? this._ec[id + '|' + p + '|' + rg.s.getTime()] || null : null);
    const A = get(cf.a, r); const B = get(cf.b, r); const PA = get(cf.a, pr);
    const waiting = (cf.a && !A) || (cf.b && !B); const bi = cf.mode === 'bat' || (cf.mode === 'grid' && !!(cf.a && cf.b));
    const va = (A && A.vals) || new Array(n).fill(null); const vb = bi ? ((B && B.vals) || new Array(n).fill(null)) : new Array(n).fill(null);
    const fut = va.map((_, j) => this._enBS(p, r.s, j).getTime() > now); let k = 0; fut.forEach((f) => { if (!f) k++; });
    const sum = (a) => a.reduce((x, v, j) => x + (fut[j] || v == null ? 0 : v), 0); const tot = sum(va); const tot2 = sum(vb);
    const ptot = PA && PA.vals ? PA.vals.slice(0, k).reduce((x, v) => x + (v || 0), 0) : 0;
    const fk = (x) => (x < 1 ? Math.round(x * 1000) + ' Wh' : x.toLocaleString(L, { minimumFractionDigits: x < 10 ? 2 : 1, maximumFractionDigits: x < 10 ? 2 : 1 }) + ' kWh');
    const fs = (x) => (x < 0 ? '−' : '+') + fk(Math.abs(x));
    const bat = cf.mode === 'bat'; const cUp = bat ? '#2ee87a' : col; const cDn = bat ? '#ff5a5a' : '#2ee87a';
    const mx = Math.max(0.0001, ...va.map((x, j) => (fut[j] ? 0 : Math.max(x || 0, vb[j] || 0))));
    const eh = this._eh; const lab = (j) => { const b = this._enBS(p, r.s, j); return p === 'd' ? pad(j) + ':00 – ' + pad((j + 1) % 24) + ':00' : p === 'y' ? b.toLocaleDateString(L, { month: 'long', year: 'numeric' }) : b.toLocaleDateString(L, { weekday: 'short', day: 'numeric', month: 'short' }); };
    const tk = (j) => { const b = this._enBS(p, r.s, j); return p === 'd' ? (j % 3 === 0 ? pad(j) : '') : p === 'w' ? b.toLocaleDateString(L, { weekday: 'short', day: 'numeric' }) : p === 'm' ? (j === 0 || (j + 1) % 5 === 0 ? String(j + 1) : '') : b.toLocaleDateString(L, { month: 'short' }); };
    const bars = va.map((x, j) => { const h1 = fut[j] || x == null ? 2 : Math.max(3, Math.round(x / mx * 100)); const h2 = fut[j] || vb[j] == null ? 2 : Math.max(3, Math.round(vb[j] / mx * 100)); const o = fut[j] ? 0.18 : eh == null || eh === j ? 1 : 0.55;
      return `<div class="enc" data-act="enh" data-j="${j}"><div class="en1"><i style="height:${h1}%;background:${eh === j ? '#fff' : cUp};opacity:${o}"></i></div>${bi ? `<div class="en2"><i style="height:${h2}%;background:${cDn};opacity:${o}"></i></div>` : ''}</div>`; }).join('');
    const ax = va.map((_, j) => `<span>${fvEsc(tk(j))}</span>`).join('');
    const ttl = p === 'd' ? d.toLocaleDateString(L, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : p === 'w' ? r.s.toLocaleDateString(L, { day: 'numeric', month: 'short' }) + ' – ' + new Date(r.e.getTime() - 864e5).toLocaleDateString(L, { day: 'numeric', month: 'short', year: 'numeric' }) : p === 'm' ? d.toLocaleDateString(L, { month: 'long', year: 'numeric' }) : String(d.getFullYear());
    const nxt = this._enR(p, this._enSh(p, d, 1)).s; const canN = nxt <= t;
    const verb = cf.mode === 'prod' ? 'ENERGIA PRODOTTA' : bat ? 'ENERGIA BATTERIA · ENTRATA E USCITA' : cf.mode === 'grid' ? (bi ? 'ENERGIA DELLA RETE · PRELIEVO E IMMISSIONE' : 'ENERGIA PRELEVATA') : 'ENERGIA CONSUMATA';
    const dl = ptot > 0 ? Math.round((tot - ptot) / ptot * 100) : 0; const up = dl >= 0; const good = cf.mode === 'prod' ? up : !up;
    const cmpTxt = !bi && ptot > 0 && k > 0 ? (up ? '▲ +' : '▼ ') + dl + ' % ' + this._t(p === 'd' ? 'rispetto a ieri' : p === 'w' ? 'rispetto alla settimana prima' : p === 'm' ? 'rispetto al mese prima' : "rispetto all'anno prima") : '';
    const l1 = bat ? '▲ ' + this._t('IN CARICA') : '▲ ' + this._t('PRELEVATA'); const l2 = bat ? '▼ ' + this._t('IN SCARICA') : '▼ ' + this._t('IMMESSA');
    const okv = va.filter((x, j) => !fut[j] && x != null); const hover = eh != null && eh < n;
    const note = waiting ? this._t('Caricamento…') : (A && A.err) || (B && B.err) ? this._t('Impossibile leggere le statistiche di energia') : !((A && A.any) || (B && B.any)) ? this._t('Nessun dato di energia in questo periodo') : hover ? lab(eh) + ' · ' + (fut[eh] ? '—' : bi ? '▲ ' + fk(va[eh] || 0) + '   ▼ ' + fk(vb[eh] || 0) : fk(va[eh] || 0)) : this._t('Tocca una barra per il dettaglio');
    const st = bi ? [[bat ? 'IN CARICA' : 'PRELEVATA', fk(tot)], [bat ? 'IN SCARICA' : 'IMMESSA', fk(tot2)], ['SALDO', fs(bat ? tot - tot2 : tot - tot2)]] : [[p === 'd' ? 'MEDIA / ORA' : p === 'y' ? 'MEDIA / MESE' : 'MEDIA / GIORNO', okv.length ? fk(tot / okv.length) : '—'], ['PICCO', okv.length ? fk(Math.max(...okv)) : '—'], ['MINIMO', okv.length ? fk(Math.min(...okv)) : '—']];
    const per = [['GIORNO', 'd'], ['SETTIMANA', 'w'], ['MESE', 'm'], ['ANNO', 'y']].map(([l, id]) => `<button type="button" class="pill ${p === id ? 'on' : ''}" data-act="enp" data-p="${id}">${this._t(l)}</button>`).join('');
    const ex = (this._config.economy || {}).export || {}; let mn = '';
    if (cf.mode === 'grid' && cf.b && ex.enabled) {
      const pr = Number(ex.price); const hasP = ex.price !== '' && ex.price != null && !isNaN(pr);
      mn = `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;border-radius:14px;border:1px solid rgba(110,231,183,.4);padding:10px 14px"><div><div class="enk">${fvEsc(this._t('ENERGIA IMMESSA IN RETE'))}</div><div class="env" style="color:#6ee7b7">${waiting ? '…' : fvEsc(fk(tot2))}</div></div><div style="text-align:right"><div class="enk">${fvEsc(this._t('RICAVO'))}</div><div class="env" style="color:#34d399">${waiting || !hasP ? (hasP ? '…' : '—') : '+' + fvEsc(this._eur(tot2 * pr))}</div><div class="enk" style="letter-spacing:.04em">${hasP ? '× ' + fvEsc(this._num(pr, 3) + ' ' + this._cur() + '/kWh') : fvEsc(this._t('Imposta il prezzo nell\'editor'))}</div></div></div>`;
    }
    el.innerHTML = `<div class="enh"><span class="enl">${this._t(verb)}</span><span style="color:${good ? '#2ee87a' : '#ff9a5c'};font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;letter-spacing:.08em">${fvEsc(cmpTxt)}</span></div>
      <div class="pills" style="align-self:flex-start;flex-wrap:wrap">${per}</div>
      <div class="enn"><button type="button" class="xb" data-act="enn" data-d="-1" aria-label="${fvEsc(this._t('Periodo precedente'))}">‹</button><span class="ent">${fvEsc(ttl)}</span><button type="button" class="xb" data-act="enn" data-d="1" aria-label="${fvEsc(this._t('Periodo successivo'))}" ${canN ? '' : 'disabled'}>›</button><input type="date" class="dti" data-act="end" value="${this._enIso(d)}" max="${this._enIso(t)}" aria-label="${fvEsc(this._t('Scegli la data'))}"><button type="button" class="pill" data-act="ent">${this._t('OGGI')}</button></div>
      <div class="entot"><div><div class="enk" style="color:${cUp}">${bi ? fvEsc(l1) : ''}</div><div class="env" style="color:${cUp}">${waiting ? '…' : fvEsc(fk(tot))}</div></div>${bi ? `<div><div class="enk" style="color:${cDn}">${fvEsc(l2)}</div><div class="env" style="color:${cDn}">${waiting ? '…' : fvEsc(fk(tot2))}</div></div>` : ''}</div>
      <div class="enbars">${bars}</div><div class="enax">${ax}</div><div class="enrd">${fvEsc(note)}</div>
      <div class="stats">${st.map(([l, v]) => `<div><span>${this._t(l)}</span><b>${fvEsc(v)}</b></div>`).join('')}</div>${mn}`;
  }

  /* ---------- costi e bolletta ---------- */
  _econ() { if (!this._hass || !this._config) return; this._ecLoad(); this._blLoad(); }
  _eco() { return this._config.economy || { export: {}, bill: {} }; }
  _cur() { return this._eco().currency || '€'; }
  _num(x, dg) { return Number(x).toLocaleString(this._lang(), { minimumFractionDigits: dg, maximumFractionDigits: dg }); }
  _eur(x) { return this._num(x, 2) + ' ' + this._cur(); }
  _econSig() { const e = this._eco(); return (e.export.enabled ? 'x' : '') + (e.bill.enabled ? 'b' : '') + (this._ecv ? this._ecv.sig : '') + '|' + (this._bl ? this._bl.sig : ''); }
  _blIds() {
    const c = this._config; const g = c.grid || {}; const inv = c.mode === 'multi' ? (c.inverters || []) : [];
    const ph = inv.map((v) => (v.phase && v.phase.energy_entity) || ''); const phO = inv.map((v) => (v.phase && v.phase.energy_out_entity) || '');
    return { tot: g.energy_entity ? [g.energy_entity] : ph.filter(Boolean), ph, out: g.energy_out_entity ? [g.energy_out_entity] : phO.filter(Boolean) };
  }
  _ecoTxt() {
    const ex = this._eco().export; if (!ex.enabled || !this._blIds().out.length) return null; const v = this._ecv; const x = v && v.kwh;
    const t = x == null ? '—' : x < 1 ? Math.round(x * 1000) + ' Wh' : this._num(x, 2) + ' kWh';
    return { t: this._t('IMMESSI OGGI'), v: '▼ ' + t };
  }
  async _ecLoad(force) {
    const ex = this._eco().export; if (!ex.enabled || !this._hass || this._ecBusy) return; const ids = this._blIds().out; if (!ids.length) return;
    const now = Date.now(); if (!force && this._ecv && now - this._ecv.ts < 120000) return; this._ecBusy = true;
    try { const s = new Date(); s.setHours(0, 0, 0, 0); const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1); let k = 0; for (const id of ids) { const r = await this._enFetch(id, 'd', { s, e }); (r.vals || []).forEach((v) => { k += v || 0; }); } this._ecv = { ts: now, kwh: k, sig: k.toFixed(2) }; }
    catch (x) { this._ecv = { ts: now, kwh: null, sig: 'e' }; }
    this._ecBusy = false; this._sigs.flow = null; this._update(false);
  }
  async _blHours(id, s, e) {
    const q = { type: 'recorder/statistics_during_period', start_time: s.toISOString(), end_time: e.toISOString(), statistic_ids: [id], period: 'hour', types: ['change', 'sum'], units: { energy: 'kWh' } };
    let res; try { res = await this._hass.callWS(q); } catch (x) { delete q.units; res = await this._hass.callWS(q); }
    const arr = (res && res[id]) || []; const out = []; let ps = null;
    arr.forEach((x) => { const t = typeof x.start === 'number' ? x.start : Date.parse(x.start); let v = x.change; if ((v == null || isNaN(v)) && x.sum != null && ps != null) v = x.sum - ps; if (x.sum != null) ps = x.sum; if (v == null || isNaN(v)) return; out.push({ t, v: Math.max(0, v) }); });
    return out;
  }
  async _blLoad(force) {
    const b = this._eco().bill; if (!b.enabled || !this._hass || this._blBusy) return; const now = Date.now(); if (!force && this._bl && now - this._bl.ts < 300000) return;
    const ids = this._blIds(); if (!ids.tot.length) { this._bl = { ts: now, miss: true, sig: 'm' }; this._sigs.flow = null; this._update(false); this._renderBlPop(); return; }
    this._blBusy = true; let res;
    try {
      const d0 = new Date(); const p = fvBillPer(b, d0); const nb = fvBillBands(b.type || 'fixed').length; const kb = new Array(nb).fill(0); const end = new Date(Math.min(p.e.getTime(), now));
      for (const id of ids.tot) { const hs = await this._blHours(id, p.s, end); hs.forEach((x) => { kb[fvBand(new Date(x.t), b)] += x.v; }); }
      const ph = []; const pe = this._blIds().ph; if (pe.filter(Boolean).length > 1) { for (const id of pe) { let k = 0; if (id) { (await this._blHours(id, p.s, end)).forEach((x) => { k += x.v; }); } ph.push(k); } }
      const t0 = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()); const dayN = Math.round((t0 - p.s) / 864e5) + 1; const daysT = Math.round((p.e - p.s) / 864e5); const el = Math.max(0.5, (now - p.s.getTime()) / 864e5);
      const cur = fvBillCalc(b, kb, dayN, p); const proj = fvBillCalc(b, kb.map((x) => x * daysT / el), daysT, p);
      res = { ts: now, p, dayN, daysT, kb, ph, cur, proj, sig: Math.round(cur.tot * 100) + '|' + dayN };
    } catch (x) { res = { ts: now, err: true, sig: 'e' }; }
    this._blBusy = false; this._bl = res; this._sigs.flow = null; this._update(false); this._renderBlPop(); this._blArchive();
  }
  async _estGet() { try { const r = await this._hass.callWS({ type: 'frontend/get_user_data', key: fvBillKey(this._config) }); const v = r && r.value; return v && Array.isArray(v.items) ? v.items.filter((h) => h && h.from && h.to) : []; } catch (x) { return null; } }
  async _estSet(items) { try { await this._hass.callWS({ type: 'frontend/set_user_data', key: fvBillKey(this._config), value: { v: 1, items } }); return true; } catch (x) { return false; } }
  /* a fine periodo la bolletta chiusa viene aggiunta allo storico come STIMATA (calcolata dalle statistiche con i prezzi impostati) e si scartano le più vecchie oltre il massimo */
  async _blArchive(force) {
    const b = this._eco().bill; if (!b.enabled || !this._hass || this._arBusy) return; const now = Date.now(); if (!force && this._arTs && now - this._arTs < 6 * 36e5) return;
    const ids = this._blIds().tot; if (!ids.length) return; this._arBusy = true; this._arTs = now;
    try {
      let est = await this._estGet(); if (est === null) { this._est = []; this._arBusy = false; return; }
      const manual = (b.history || []).filter((h) => h && h.from && h.to); const mx = b.period === 'mo' ? 12 : 6; const nb = fvBillBands(b.type || 'fixed').length; let ch = false;
      const n0 = est.length; est = est.filter((h) => !manual.some((x) => fvOverlap(x, h))); if (est.length !== n0) ch = true;
      const lim = b.start ? new Date(b.start + 'T00:00:00') : null; const hasLim = !!lim && !isNaN(lim); let p = fvBillPer(b, new Date()); let n = 0;
      while (n < mx) {
        p = fvBillPer(b, new Date(p.s.getTime() - 1)); n++; if (hasLim ? p.s < lim : n > 1) break;
        const it = { from: fvIso(p.s), to: fvIso(p.e) }; if (manual.some((x) => fvOverlap(x, it)) || est.some((x) => fvOverlap(x, it))) continue;
        const kb = new Array(nb).fill(0); for (const id of ids) { (await this._blHours(id, p.s, p.e)).forEach((x) => { kb[fvBand(new Date(x.t), b)] += x.v; }); }
        const c = fvBillCalc(b, kb, Math.round((p.e - p.s) / 864e5), p); if (c.kwh > 0) { est.push(Object.assign(it, { kwh: Math.round(c.kwh * 10) / 10, total: Math.round(c.tot * 100) / 100 })); ch = true; }
      }
      const keep = fvBillMerge(manual, est, mx).filter((h) => h.est); const k2 = est.filter((h) => keep.some((k) => k.from === h.from && k.to === h.to)); if (k2.length !== est.length) ch = true;
      est = k2.sort((a, c2) => (a.from < c2.from ? -1 : 1)); if (ch) await this._estSet(est); this._est = est;
    } catch (x) { if (!this._est) this._est = []; }
    this._arBusy = false; this._renderBlPop();
  }
  _blChip() {
    const b = this._eco().bill; if (!b.enabled) return ''; const l = this._bl; const tx = l && !l.miss && !l.err && l.cur ? this._t('BOLLETTA') + ' ' + this._eur(l.cur.tot) + ' · ' + this._t('GIORNO {0}/{1}', l.dayN, l.daysT) + ' · ' + this._t('STORICO') + ' ›' : this._t('BOLLETTE') + ' ›';
    return `<button type="button" class="chip" data-act="blpop" aria-label="${fvEsc(this._t('Apri bollette'))}" style="border-color:rgba(110,231,183,.5);background:rgba(110,231,183,.1);color:#6ee7b7;cursor:pointer;white-space:nowrap">€ ${fvEsc(tx)}</button>`;
  }
  _blLbl(h) {
    const L = this._lang(); const f = new Date(h.from + 'T00:00:00'); const t = new Date(h.to + 'T00:00:00'); if (isNaN(f) || isNaN(t)) return '—'; const l = new Date(t.getTime() - 864e5);
    const m = (x) => { const s = x.toLocaleDateString(L, { month: 'short' }).replace('.', ''); return s.charAt(0).toUpperCase() + s.slice(1); };
    if (f.getFullYear() === l.getFullYear()) return f.getMonth() === l.getMonth() ? m(f) + ' ' + f.getFullYear() : m(f) + ' – ' + m(l) + ' ' + l.getFullYear();
    return m(f) + ' ' + f.getFullYear() + ' – ' + m(l) + ' ' + l.getFullYear();
  }
  _blShort(h) {
    const L = this._lang(); const f = new Date(h.from + 'T00:00:00'); const t = new Date(h.to + 'T00:00:00'); if (isNaN(f) || isNaN(t)) return '—'; const l = new Date(t.getTime() - 864e5);
    const m = (x) => x.toLocaleDateString(L, { month: 'short' }).replace('.', '').toUpperCase();
    return f.getFullYear() === l.getFullYear() && f.getMonth() === l.getMonth() ? m(f) : m(f) + '–' + m(l);
  }
  _renderBlPop() {
    const pop = this._$('blpop'); const body = this._$('blbody'); if (!pop || !body) return; this._popOn(pop, !!this._blOpen); if (!this._blOpen) return;
    const b = this._eco().bill; const L = this._lang(); const hist = fvBillMerge(b.history, this._est, b.period === 'mo' ? 12 : 6); const l = this._bl; const T = (x) => fvEsc(this._t(x));
    const lab = (t) => `<div class="mono" style="font-size:9.5px;letter-spacing:.12em;color:rgba(255,255,255,.55)">${t}</div>`;
    let hero = '';
    if (!l || (!l.cur && !l.miss && !l.err)) hero = `<div class="bhint" style="padding:6px 2px">${T('Caricamento…')}</div>`;
    else if (l.miss) hero = `<div class="bhint" style="padding:6px 2px;color:rgba(255,255,255,.7)">${T("Per la stima della bolletta scegli il contatore dell'energia prelevata della Rete (Fonti e casa).")}</div>`;
    else if (l.err) hero = `<div class="bhint" style="padding:6px 2px;color:rgba(255,255,255,.7)">${T('Impossibile leggere le statistiche di energia')}</div>`;
    else {
      const c = l.cur; const bl = fvBillBands(b.type || 'fixed'); const ps = l.p; const pl = ps.s.toLocaleDateString(L, { day: 'numeric', month: 'short' }) + ' – ' + new Date(ps.e.getTime() - 864e5).toLocaleDateString(L, { day: 'numeric', month: 'short' });
      const enl = this._t('Energia') + ' · ' + (bl.length > 1 ? l.kb.map((k, i) => this._t(bl[i]) + ' ' + Math.round(k)).join(' · ') + ' kWh' : Math.round(c.kwh) + ' kWh');
      const rows = [[enl, c.en], [this._t('Rete e oneri'), c.rete], c.qf ? [this._t('Quota fissa'), c.qf] : null, c.qp ? [this._t('Quota potenza') + ' · ' + this._num(Number(b.power_kw) || 0, 1) + ' kW', c.qp] : null, c.ac ? [this._t('Accisa'), c.ac] : null, [this._t('IVA {0} %', this._num(c.vat, 0)), c.iv], [this._t('Totale bolletta'), c.tb, 1], c.tv ? [this._t('Canone TV'), c.tv] : null].filter(Boolean);
      const phl = l.ph && l.ph.length > 1 ? `<div class="mono" style="font-size:10.5px;color:#9fc7ff;padding:6px 10px;border-radius:10px;border:1px solid rgba(143,168,255,.35);background:rgba(143,168,255,.07)">${T('PRELIEVO PER FASE')} · ${l.ph.map((k, i) => 'L' + (i + 1) + ' ' + Math.round(k)).join(' · ')} kWh</div>` : '';
      hero = `<div style="border-radius:16px;border:1px solid rgba(110,231,183,.4);background:rgba(110,231,183,.06);padding:12px 14px;display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap"><div class="mono" style="font-size:10px;letter-spacing:.18em;color:#6ee7b7">${T('PROSSIMA BOLLETTA · STIMA IN TEMPO REALE')}</div><div class="mono" style="font-size:9.5px;color:rgba(255,255,255,.55)">${fvEsc(pl)} · ${fvEsc(this._t('giorno {0} di {1}', l.dayN, l.daysT))}</div></div>
        <div style="display:flex;align-items:baseline;gap:12px;flex-wrap:wrap"><div style="font-size:30px;font-weight:800;color:#6ee7b7">${fvEsc(this._eur(c.tot))}</div><div style="font-size:12px;color:rgba(255,255,255,.65)">${fvEsc(this._t('finora'))} · ${fvEsc(Math.round(c.kwh) + ' kWh')} · ${fvEsc(this._eur(c.tot / Math.max(1, l.dayN)) + ' ' + this._t('al giorno'))}</div></div>
        <div style="height:6px;border-radius:3px;background:rgba(255,255,255,.1);overflow:hidden"><div style="height:100%;width:${Math.min(100, Math.round(l.dayN / l.daysT * 100))}%;background:#6ee7b7"></div></div>
        <div style="font-size:12.5px;color:rgba(255,255,255,.8)">${T('A fine periodo, a questo ritmo:')} <b>≈ ${fvEsc(this._eur(l.proj.tot))}</b></div>${phl}
        <div style="border-top:1px solid rgba(255,255,255,.1)">${rows.map((r) => `<div class="blrow" style="${r[2] ? 'border-top:1px solid rgba(255,255,255,.18);font-weight:700' : ''}"><span style="color:rgba(255,255,255,.75)">${fvEsc(r[0])}</span><span>${fvEsc(this._eur(r[1]))}</span></div>`).join('')}</div></div>`;
    }
    let histHtml = '';
    if (hist.length) {
      const sel = this._blSel != null && hist[this._blSel] ? this._blSel : hist.length - 1; const mx = Math.max(1, ...hist.map((h) => Number(h.total) || 0)); const tot = hist.reduce((a, h) => a + (Number(h.total) || 0), 0); const kt = hist.reduce((a, h) => a + (Number(h.kwh) || 0), 0);
      const cur = hist[sel]; const prev = sel > 0 ? hist[sel - 1] : null; const df = prev ? (Number(cur.total) || 0) - (Number(prev.total) || 0) : 0;
      const tiles = [[this._t('TOTALE 12 MESI'), this._eur(tot), this._t('{0} bollette', hist.length)], [this._t('ENERGIA PRELEVATA'), kt ? Math.round(kt) + ' kWh' : '—', this._t('nel periodo')]];
      histHtml = `<div style="display:flex;flex-wrap:wrap;gap:8px">${tiles.map((t) => `<div style="flex:1 1 130px;border-radius:14px;border:1px solid rgba(255,255,255,.12);padding:8px 12px">${lab(fvEsc(t[0]))}<div style="font-size:18px;font-weight:700">${fvEsc(t[1])}</div><div class="mono" style="font-size:9px;color:rgba(255,255,255,.45)">${fvEsc(t[2])}</div></div>`).join('')}</div>
        <div style="border-radius:16px;border:1px solid rgba(255,255,255,.12);padding:12px 14px;display:flex;flex-direction:column;gap:8px">
          <div style="font-size:12.5px;color:rgba(255,255,255,.8)">${fvEsc(this._blLbl(cur))}${cur.est ? ` <i class="mono" style="font-size:9px;font-style:normal;letter-spacing:.1em;padding:1px 6px;border-radius:999px;border:1px dashed rgba(95,208,255,.6);color:#5fd0ff">${T('STIMATA')}</i>` : ''} · <b style="font-size:16px">${fvEsc(this._eur(Number(cur.total) || 0))}</b>${cur.kwh ? ' · ' + fvEsc(Math.round(cur.kwh) + ' kWh') : ''} · <span style="color:${df > 0 ? '#ffb066' : '#6ee7b7'}">${prev ? fvEsc((df >= 0 ? '+' : '−') + this._eur(Math.abs(df)) + ' ' + this._t('rispetto alla precedente')) : T('prima bolletta dello storico')}</span></div>
          <div style="display:flex;align-items:flex-end;gap:8px;height:150px">${hist.map((h, i) => `<button type="button" class="blbar" data-act="blsel" data-j="${i}" aria-label="${fvEsc(this._blLbl(h))}"><span class="mono" style="font-size:10px;color:${i === sel ? '#fff' : 'rgba(255,255,255,.55)'}">${fvEsc(Math.round(Number(h.total) || 0) + ' ' + this._cur())}</span><span style="width:100%;height:${Math.round((Number(h.total) || 0) / mx * 120)}px;border-radius:8px 8px 3px 3px;background:${i === sel ? 'linear-gradient(180deg,#5fd0ff,#2b7fb0)' : 'rgba(95,208,255,.28)'};border:1px ${h.est ? 'dashed' : 'solid'} ${i === sel ? '#5fd0ff' : 'rgba(95,208,255,.4)'}"></span></button>`).join('')}</div>
          <div style="display:flex;gap:8px">${hist.map((h) => `<div class="mono" style="flex:1;min-width:0;text-align:center;font-size:9px;color:rgba(255,255,255,.55)">${fvEsc(this._blShort(h))}</div>`).join('')}</div></div>
        <div style="border-radius:16px;border:1px solid rgba(255,255,255,.12);overflow:hidden">${hist.slice().reverse().map((h) => { const j = hist.indexOf(h); const k = Number(h.kwh) || 0; const t = Number(h.total) || 0; return `<button type="button" data-act="blsel" data-j="${j}" style="width:100%;display:grid;grid-template-columns:1.6fr 1fr 1fr;gap:6px;padding:10px 14px;border:0;border-top:1px solid rgba(255,255,255,.08);background:${j === sel ? 'rgba(95,208,255,.10)' : 'transparent'};text-align:left;font-size:12.5px;color:inherit"><span>${fvEsc(this._blLbl(h))}${h.est ? ` <i class="mono" style="font-size:9px;font-style:normal;letter-spacing:.1em;padding:1px 6px;border-radius:999px;border:1px dashed rgba(95,208,255,.6);color:#5fd0ff">${T('STIMATA')}</i>` : ''}</span><span style="text-align:right">${k ? fvEsc(Math.round(k) + ' kWh') : '—'}</span><span style="text-align:right;font-weight:700">${fvEsc(this._eur(t))}</span></button>`; }).join('')}</div>${hist.some((h) => h.est) ? `<div class="bhint">${T("STIMATA: calcolata in automatico con i tuoi prezzi. Per l'importo reale modificala nell'editor (Costi e bolletta).")}</div>` : ''}`;
    } else histHtml = `<div class="bhint">${T("Nessuna bolletta nello storico. Aggiungile dall'editor della card (Costi e bolletta).")}</div>`;
    body.innerHTML = `<div style="display:flex;flex-direction:column;gap:14px;padding:20px">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px"><div><div class="mono" style="font-size:11px;letter-spacing:.22em;color:#6ee7b7">${T('BOLLETTE')}</div><div class="mono" style="font-size:10px;letter-spacing:.12em;color:rgba(255,255,255,.5);margin-top:4px">${fvEsc(this._t('STORICO · ULTIMI 12 MESI · {0} BOLLETTE', hist.length))}</div></div><button type="button" class="xb" data-act="blclose" aria-label="${fvEsc(this._t('Chiudi'))}">✕</button></div>${hero}${histHtml}</div>`;
  }

  /* ---------- storico potenze ---------- */
  _renderHist() {
    const el = this._$('hist'); if (!el) return; const h = this._config.history; const list = h.series.filter((s) => s.entity);
    if (!list.length) { el.innerHTML = `<div class="box"><div class="hh"><span>${fvEsc(h.title || this._t('STORICO'))}</span></div><div class="empty" style="margin-top:12px">${this._t("Aggiungi le serie del grafico dall'editor.")}</div></div>`; return; }
    const rg = (r) => `<button type="button" class="pill ${this._hrng === r ? 'on' : ''}" data-act="range" data-t="h" data-r="${r}">${this._t(FV_RANGES[r].label).replace(' ', '')}</button>`;
    const cols = ['#5fd0ff', '#ffb43a', '#6f9bff', '#2ee87a', '#ff8a5c', '#b28cff'];
    const hp = h.height || 260;
    this._hov = false;
    el.innerHTML = `<div class="box" style="display:flex;flex-direction:column;gap:12px"><div class="hh"><span>${fvEsc(h.title || this._t('STORICO'))} · ${fvEsc(this._t({ '24h': 'ULTIME 24 ORE', '7g': 'ULTIMI 7 GIORNI', '30g': 'ULTIMI 30 GIORNI' }[this._hrng]))}</span><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><div class="hz" id="hz"><span class="zb" id="hzb"></span><button type="button" class="rs" data-act="hzreset">${fvEsc(this._t('RESET'))}</button></div><div class="pills">${h.ranges.map(rg).join('')}</div></div></div>
      <div class="plotw"><div class="yax" id="hy" style="height:${hp}px;width:52px"></div><div class="pc"><div class="cplot" id="hp" data-k="h" style="height:${hp}px"></div><div class="xl" id="hx"></div></div></div>
      <div class="sbw" id="hsbw"><div class="sb" id="hsb" data-sb="1"><i id="hsbt"></i></div><div class="sbh">${fvEsc(this._t('Trascina la barra per scorrere nel tempo.'))}</div></div>
      <div class="leg lgv" id="hl">${h.series.filter((s) => s.entity).map((s, k) => `<span><i style="background:${fvHex(s.color, cols[k % 6])}"></i>${fvEsc(this._name(s))}<b data-now="${k}"></b></span>`).join('')}</div></div>`;
    this._patchLegend(); this._paint('h');
  }
  _patchLegend() {
    const el = this._$('hl'); if (!el || this._hov) return; const list = this._config.history.series.filter((s) => s.entity);
    el.querySelectorAll('[data-now]').forEach((b) => {
      const s = list[+b.dataset.now]; if (!s) return; const v = this._raw(s.entity); const u = this._unit(s.entity);
      b.textContent = v == null ? '' : this._f(v, 0) + (u ? ' ' + u : '');
    });
  }

  /* ---------- inverter ---------- */
  /* impostazioni inverter in uso: quelle dell'inverter aperto (multi inverter) oppure quelle generali */
  _ax() { const c = this._config; return this._axi != null && c.inverters[this._axi] ? c.inverters[this._axi].axpert : c.axpert; }
  _lockCfg() { const lk = this._config.axpert.lock; return { on: !!(lk.enabled && String(lk.pin || '').length), pin: String(lk.pin || ''), sec: Math.max(5, +lk.seconds || 30), pc: lk.protect_controls !== false, ps: lk.protect_switches !== false }; }
  _locked(kind) { const k = this._lockCfg(); return k.on && (kind === 'sw' ? k.ps : k.pc) && this._lock.left <= 0; }
  _guard(kind, run) {
    const k = this._lockCfg(); if (!k.on || !(kind === 'sw' ? k.ps : k.pc)) { run(); return; }
    if (this._lock.left > 0) { this._lock.left = k.sec; run(); return; }
    this._pend = run; this._lock = { left: 0, ask: true, pin: '', err: false, want: kind }; this._sigs.axp = null; this._update();
  }
  _startTimer() {
    clearInterval(this._iv);
    this._iv = setInterval(() => {
      this._lock.left--; const e = this.shadowRoot.querySelector('[data-left]');
      if (this._lock.left <= 0) { clearInterval(this._iv); this._lock.left = 0; this._sigs.axp = null; this._update(); } else if (e) e.textContent = this._lock.left;
    }, 1000);
  }
  _key(d) {
    const k = this._lockCfg(); const L = this._lock;
    if (d === 'x') { this._pend = null; this._lock = { left: 0, ask: false, pin: '', err: false, want: null }; }
    else if (d === 'b') { L.pin = L.pin.slice(0, -1); L.err = false; }
    else {
      L.pin += d; L.err = false;
      if (L.pin.length >= k.pin.length) {
        if (L.pin === k.pin) { const run = this._pend; this._pend = null; this._lock = { left: k.sec, ask: false, pin: '', err: false, want: null }; this._startTimer(); if (run) run(); }
        else { L.pin = ''; L.err = true; }
      }
    }
    this._sigs.axp = null; this._update();
  }
  _fid(it) { const st = this._st(it.entity); return { st, dead: !st || st.state === 'unavailable' || st.state === 'unknown' }; }
  _renderAxp() {
    const el = this._$('axp'); if (!el) return; const ax = this._ax(); const lk = this._lockCfg(); const L = this._lock; const O = FV_COL.axp;
    const lockI = (s) => fvIcon('lock', 'rgba(255,255,255,.65)', s || 16, 2);
    const nm = { ctl: this._t('PASSWORD PER MODIFICARE LE IMPOSTAZIONI'), sw: this._t('PASSWORD PER COMANDARE GLI INTERRUTTORI') };
    let keypad = '';
    if (lk.on && L.ask) {
      const dots = Array.from({ length: lk.pin.length }, (_, i) => `<i style="${i < L.pin.length ? 'background:' + (L.err ? '#ff5a5a' : O) + ';' : ''}${L.err ? 'border-color:#ff5a5a' : ''}"></i>`).join('');
      const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => `<button type="button" data-act="key" data-d="${d}">${d}</button>`).join('') + '<button type="button" data-act="key" data-d="x" aria-label="' + this._t('Annulla') + '">✕</button><button type="button" data-act="key" data-d="0">0</button><button type="button" data-act="key" data-d="b" aria-label="' + this._t('Cancella') + '">⌫</button>';
      keypad = `<div class="kp"><span class="kt">${nm[L.want] || nm.ctl}</span><div class="kd">${dots}</div><span class="ke">${L.err ? this._t('PASSWORD ERRATA') : ''}</span><div class="kg">${keys}</div></div>`;
    }
    let status = '';
    if (lk.on && !L.ask) status = L.left > 0 ? `<div class="unl"><span>${this._t('SBLOCCATO · SI RIBLOCCA TRA {0} s', `<b data-left="1" style="font-weight:500">${L.left}</b>`)}</span><button type="button" data-act="relock">${this._t('BLOCCA')}</button></div>` : `<div class="lkr">${lockI(14)}${this._t('IMPOSTAZIONI E INTERRUTTORI PROTETTI DA PASSWORD')}</div>`;
    const lc = this._locked('ctl'); const ls = this._locked('sw'); const dead = ax.controls.concat(ax.switches).filter((i) => i.entity);
    const online = !dead.length || dead.some((i) => !this._fid(i).dead);
    const ctl = ax.controls.map((it, i) => {
      if (!it.entity) return ''; const { st, dead: dd } = this._fid(it); const name = this._name(it); const dom = fvDomain(it.entity); const a = (st && st.attributes) || {};
      if (dom === 'number' || dom === 'input_number') {
        const v = this._raw(it.entity); const u = a.unit_of_measurement || '';
        return `<div class="stp" ${dd ? 'style="opacity:.55"' : ''}><div style="justify-content:space-between"><span class="lab">${fvEsc(name.toUpperCase())}</span>${lc ? lockI() : ''}</div><div><button type="button" data-act="step" data-i="${i}" data-d="-1" aria-label="${this._t('Diminuisci')}">−</button><b>${v == null ? '—' : fvEsc(this._f(v) + (u ? ' ' + u : ''))}</b><button type="button" data-act="step" data-i="${i}" data-d="1" aria-label="${this._t('Aumenta')}">+</button></div></div>`;
      }
      const opts = Array.isArray(a.options) ? a.options : []; const cur = st ? st.state : '';
      if ((it.display === 'segments' || (it.display !== 'dropdown' && opts.length > 0 && opts.length <= 3)) && opts.length) {
        return `<div style="display:flex;flex-direction:column;gap:6px;${dd ? 'opacity:.55' : ''}"><span class="lab" style="display:flex;justify-content:space-between">${fvEsc(name.toUpperCase())}${lc ? lockI() : ''}</span><div class="seg" style="grid-template-columns:repeat(${opts.length},minmax(0,1fr))">${opts.map((o) => `<button type="button" class="${o === cur ? 'on' : ''}" data-act="opt" data-i="${i}" data-v="${fvEsc(o)}">${fvEsc(o)}</button>`).join('')}</div></div>`;
      }
      return `<label class="fld" ${dd ? 'style="opacity:.55"' : ''}><span class="lab">${fvEsc(name.toUpperCase())}</span>${lc ? `<button type="button" class="ov" data-act="ask" data-kind="ctl" aria-label="${this._t('Sblocca con password per modificare')}"></button><span class="lk">${lockI()}</span>` : ''}<select data-act="sel" data-i="${i}">${opts.map((o) => `<option value="${fvEsc(o)}" ${o === cur ? 'selected' : ''}>${fvEsc(o)}</option>`).join('') || `<option>${fvEsc(cur || '—')}</option>`}</select></label>`;
    }).join('');
    const sws = ax.switches.map((it, i) => {
      if (!it.entity) return ''; const { st, dead: dd } = this._fid(it); const on = st && st.state === 'on';
      return `<button type="button" class="sw" data-act="tog" data-i="${i}" style="border-color:${on ? O + '80' : 'rgba(255,255,255,.1)'};background:${on ? O + '1a' : 'rgba(255,255,255,.03)'};box-shadow:${on ? '0 0 22px ' + O + '29' : 'none'};opacity:${dd ? .55 : 1}">
        <span class="ib" style="border-color:${on ? O + '80' : 'rgba(255,255,255,.1)'}">${fvIcon(it.icon || 'bolt', on ? O : 'rgba(255,255,255,.6)', 20, 1.8)}</span>
        <span class="sn"><b>${fvEsc(this._name(it))}</b><i style="color:${on ? O : 'rgba(255,255,255,.6)'}">${dd ? this._t('NON DISPONIBILE') : on ? this._t('ATTIVO') : this._t('SPENTO')}</i></span>${ls ? lockI(18) : ''}<span class="tg ${on ? 'on' : ''}" style="background:${on ? O : 'rgba(255,255,255,.18)'}"></span></button>`;
    }).join('');
    const rds = ax.readings.filter((r) => r.entity);
    const rd = rds.length ? `<div class="rd"><button type="button" data-act="rd" aria-expanded="${this._rdOpen}"><span>${fvEsc(ax.readings_title || this._t('Inverter FV'))}</span><span style="transform:rotate(${this._rdOpen ? 180 : 0}deg);display:flex">${fvIcon('chev', 'rgba(255,255,255,.8)', 18, 2)}</span></button>${this._rdOpen ? `<div class="gr">${rds.map((r, k) => `<div><span>${fvEsc(this._name(r).toUpperCase())}</span><b data-rd="${k}"></b></div>`).join('')}</div>` : ''}</div>` : '';
    const empty = !ctl && !sws && !rd ? `<div class="empty">${this._t("Aggiungi impostazioni, interruttori e letture dall'editor.")}</div>` : '';
    el.innerHTML = `<div class="axp"><div class="axh"><span class="lg"><span>${fvIcon('inv', O, 22, 1.7)}</span><span><b>${fvEsc(ax.title || (this._axi != null ? (this._config.inverters[this._axi].name || this._t('Inverter {0}', this._axi + 1)) : this._t('Inverter')))}</b><i>${this._t('INVERTER · IMPOSTAZIONI')}</i></span></span><span class="mono" style="font-size:10px;letter-spacing:.14em;color:${online ? '#2ee87a' : '#ff5a5a'}">● ${online ? this._t('ONLINE') : this._t('OFFLINE')}</span></div>
      ${keypad}${status}${ctl ? `<div class="ctl">${ctl}</div>` : ''}${sws ? `<div class="ctl">${sws}</div>` : ''}${rd}${empty}</div>`;
    this._patchReadings();
  }
  _patchReadings() {
    const el = this._$('axp'); if (!el) return; const rds = this._ax().readings.filter((r) => r.entity);
    el.querySelectorAll('[data-rd]').forEach((b) => {
      const r = rds[+b.dataset.rd]; if (!r) return; const st = this._st(r.entity); if (!st) { b.textContent = '—'; return; }
      const v = parseFloat(st.state); const u = st.attributes.unit_of_measurement;
      b.textContent = isNaN(v) ? st.state : this._f(v, r.decimals) + (u ? ' ' + u : '');
    });
  }

  /* ---------- eventi ---------- */
  _closePop() {
    const pp = this._$('pop'); this._popOn(pp, false);
    clearInterval(this._iv); this._lock = { left: 0, ask: false, pin: '', err: false, want: null }; this._pend = null; this._sigs.axp = null; this._update();
  }
  _click(e) {
    if (e.target && e.target.id === 'pop') { this._closePop(); return; }
    if (e.target && e.target.id === 'cpop') { this._closeSel(); return; }
    if (e.target && e.target.id === 'tdpop') { this._tpf = null; this._renderTd(); return; }
    if (e.target && e.target.id === 'spop') { this._subOpen = null; this._renderSubPop(); return; }
    if (e.target && e.target.id === 'bpop') { this._bpOpen = false; this._renderBatPop(); return; }
    if (e.target && e.target.id === 'blpop') { this._blOpen = false; this._renderBlPop(); return; }
    const p = e.composedPath ? e.composedPath() : []; const el = p.find((n) => n && n.dataset && n.dataset.act); if (!el) return; const a = el.dataset.act; const ax = this._ax(); const i = +el.dataset.i;
    if (a === 'open' || a === 'sub' || a === 'bpop' || a === 'blpop' || a === 'axpop' || a === 'tpf') { const r = el.getBoundingClientRect(); this._org = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; if (a === 'sub') this._orgSub = this._org; }
    if (a === 'open') {
      const kind = el.dataset.kind;
      if (kind === 'ind') {
        const same = this._sel && this._sel.kind === kind && this._sel.i === i; this._sel = same ? null : { kind, i }; this._met = 'w'; this._sigs.tiles = null; this._update();
        if (!same) { const pn = this._$('panel'); if (pn && pn.scrollIntoView) pn.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      } else { if (kind === 'sub') { this._subOpen = null; this._renderSubPop(); } this._tpf = null; this._renderTd(); this._sel = { kind, i, key: el.dataset.key || '' }; this._met = el.dataset.met || 'w'; this._pkey = null; this._sigs.tiles = null; this._update(); }
    } else if (a === 'close') this._closeSel();
    else if (a === 'tpf') { this._tpf = i; this._renderTd(); this._loadAll(); }
    else if (a === 'tdclose') { this._tpf = null; this._renderTd(); }
    else if (a === 'sub') this._openSub(el.dataset.ref);
    else if (a === 'spclose') { this._subOpen = null; this._renderSubPop(); }
    else if (a === 'doact') this._doAct();
    else if (a === 'met') { this._met = el.dataset.m; this._pkey = null; this._update(); }
    else if (a === 'bpop') { this._bpOpen = true; this._renderBatPop(); }
    else if (a === 'blpop') { this._blOpen = true; this._blSel = null; this._renderBlPop(); this._blLoad(true); this._blArchive(true); }
    else if (a === 'blclose') { this._blOpen = false; this._renderBlPop(); }
    else if (a === 'blsel') { this._blSel = +el.dataset.j; this._renderBlPop(); }
    else if (a === 'bpclose') { this._bpOpen = false; this._renderBatPop(); }
    else if (a === 'axpop') { this._axi = el.dataset.ax != null && el.dataset.ax !== '' ? +el.dataset.ax : null; this._sigs.axp = null; this._update(); this._popOn(this._$('pop'), true); }
    else if (a === 'popclose') this._closePop();
    else if (a === 'enp') { this._ep = el.dataset.p; this._eh = null; this._renderEn(); this._enLoad(); }
    else if (a === 'enn') { const { d, t } = this._enDay(); let nd = this._enSh(this._ep, d, +el.dataset.d); if (nd > t) nd = t; this._ed = this._enIso(nd); this._eh = null; this._renderEn(); this._enLoad(); }
    else if (a === 'ent') { this._ed = null; this._eh = null; this._renderEn(); this._enLoad(); }
    else if (a === 'enh') { const j = +el.dataset.j; this._eh = this._eh === j ? null : j; this._renderEn(); }
    else if (a === 'hzreset') { this._hz = null; this._paint('h'); }
    else if (a === 'range') {
      if (el.dataset.t === 'p') { this._prng = el.dataset.r; this._pkey = null; } else { this._hrng = el.dataset.r; this._hz = null; this._sigs.hist = null; }
      this._update(); this._loadAll();
    } else if (a === 'ask') this._guard(el.dataset.kind, () => {});
    else if (a === 'key') this._key(el.dataset.d);
    else if (a === 'relock') { clearInterval(this._iv); this._lock = { left: 0, ask: false, pin: '', err: false, want: null }; this._sigs.axp = null; this._update(); }
    else if (a === 'rd') { this._rdOpen = !this._rdOpen; this._sigs.axp = null; this._update(); }
    else if (a === 'opt') { const it = ax.controls[i]; if (it && this._hass) this._guard('ctl', () => this._hass.callService(fvDomain(it.entity), 'select_option', { entity_id: it.entity, option: el.dataset.v })); }
    else if (a === 'step') {
      const it = ax.controls[i]; if (!it || !this._hass) return; const st = this._st(it.entity); if (!st) return; const at = st.attributes; const step = +at.step || 1; const v = parseFloat(st.state); if (isNaN(v)) return;
      let nv = v + (+el.dataset.d) * step; if (at.min != null) nv = Math.max(+at.min, nv); if (at.max != null) nv = Math.min(+at.max, nv);
      /* arrotonda ai decimali del passo (o del valore attuale, se ne ha di più): 0,2 + 0,1 deve dare 0,3 e non 0,30000000000000004 */
      nv = Number(nv.toFixed(Math.min(12, Math.max(fvDecs(at.step != null ? at.step : step), fvDecs(st.state)))));
      this._guard('ctl', () => this._hass.callService(fvDomain(it.entity), 'set_value', { entity_id: it.entity, value: nv }));
    } else if (a === 'tog') { const it = ax.switches[i]; if (it && this._hass) this._guard('sw', () => this._hass.callService('homeassistant', 'toggle', { entity_id: it.entity })); }
  }
  _change(e) {
    const el = e.composedPath ? e.composedPath()[0] : e.target; if (el && el.dataset && el.dataset.act === 'end') { if (el.value) { this._ed = el.value; this._eh = null; this._renderEn(); this._enLoad(); } return; }
    if (!el || !el.dataset || el.dataset.act !== 'sel' || !this._hass) return;
    const it = this._ax().controls[+el.dataset.i]; if (!it) return; const v = el.value;
    this._guard('ctl', () => this._hass.callService(fvDomain(it.entity), 'select_option', { entity_id: it.entity, option: v }));
  }
}

/* ======================= EDITOR ======================= */
const FV_ED_CSS = `
:host { display: block; }
.ed { display: flex; flex-direction: column; gap: 14px; }
.multi details[data-id="src.solar"], .multi details[data-id="src.battery"], .multi details[data-id="src.battery2"], .multi details[data-id="src.home"], .multi details[data-id="loads"], .multi details[data-id="ups"], .multi details[data-id="tri"], .single details[data-id="inverters"], .single details[data-id="three_phase"], .single details[data-id="tri"],
.tri details[data-id="inverters"], .tri details[data-id="src.battery2"], .tri details[data-id="src.home"], .tri details[data-id="loads"], .tri details[data-id="ups"] { display: none; }
label { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: var(--secondary-text-color); }
input[type=text], input[type=number], select { font: inherit; font-size: 14px; padding: 10px 12px; border-radius: 10px; min-height: 40px;
  border: 1px solid var(--divider-color, #666); background: var(--card-background-color, transparent); color: var(--primary-text-color); }
input[type=color] { width: 100%; height: 40px; padding: 2px; border-radius: 10px; border: 1px solid var(--divider-color, #666); background: transparent; }
label.chk { flex-direction: row; align-items: center; gap: 10px; font-size: 14px; color: var(--primary-text-color); }
label.chk input { width: auto; }
details { border: 1px solid var(--divider-color, #666); border-radius: 12px; padding: 0 14px; }
details details { border-color: color-mix(in srgb, var(--divider-color, #666) 70%, transparent); background: color-mix(in srgb, var(--primary-text-color, #fff) 3%, transparent); }
summary { cursor: pointer; padding: 13px 0; font-weight: 600; font-size: 14px; }
.tb { display: flex; flex-direction: column; gap: 12px; padding: 0 0 14px; }
.g2 > *, .g3 > *, .thr > * { min-width: 0; }
input[type=text], input[type=number], select { width: 100%; box-sizing: border-box; }
.g2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.g3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; }
.chks { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.hint { font-size: 12px; color: var(--secondary-text-color); line-height: 1.5; }
.bar { display: flex; flex-wrap: wrap; gap: 6px; }
.b { font: inherit; font-size: 12.5px; padding: 7px 12px; border-radius: 999px; cursor: pointer; border: 1px solid var(--divider-color, #666); background: transparent; color: var(--primary-text-color); }
.b:hover { border-color: var(--primary-color); }
.b[disabled] { opacity: .4; cursor: default; }
.b.pri { border-color: var(--primary-color); color: var(--primary-color); }
.b.del { color: var(--error-color, #db4437); }
.sub { border-top: 1px dashed var(--divider-color, #666); padding-top: 10px; display: flex; flex-direction: column; gap: 10px; }
.sub h4 { margin: 0; font-size: 13px; font-weight: 600; color: var(--primary-text-color); }
.thr { display: grid; grid-template-columns: 1fr 70px auto; gap: 8px; align-items: end; }
ha-entity-picker { display: block; }
`;

class FvHudCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    const r = this.shadowRoot;
    r.addEventListener('input', (e) => this._field(e));
    r.addEventListener('change', (e) => this._field(e));
    r.addEventListener('click', (e) => this._click(e));
    r.addEventListener('toggle', (e) => { const d = e.target; if (d && d.dataset && d.dataset.id) { if (d.open) { const nw = !this._open.has(d.dataset.id); this._open.add(d.dataset.id); /* aprendo «Costi e bolletta» ricarico le bollette stimate, così si vede sempre l'ultima versione salvata dalla card */ if (nw && d.dataset.id === 'eco') this._estLoad(); } else this._open.delete(d.dataset.id); } }, true);
  }
  _ul() { return fvUiLang(this._config ? this._config.language : null, this._hass); }
  _t(s, ...a) { return fvTr(this._ul(), s, a); }
  get _open() { return FvHudCardEditor._O || (FvHudCardEditor._O = new Set(['g'])); }
  set _open(v) { FvHudCardEditor._O = v; }
  /* riallinea le sezioni aperte con quelle davvero aperte nel DOM prima di ridisegnare, così una modifica non le richiude */
  _syncOpen() {
    const cur = new Map(); this.shadowRoot.querySelectorAll('details[data-id]').forEach((d) => cur.set(d.dataset.id, d.open));
    if (!cur.size) return; const next = new Set(); this._open.forEach((id) => { if (!cur.has(id)) next.add(id); }); cur.forEach((o, id) => { if (o) next.add(id); }); this._open = next;
  }
  setConfig(config) {
    const s = JSON.stringify(config); if (this._emitted === s) return;
    const c = fvCleanLists(JSON.parse(s));
    ['solar', 'grid', 'battery', 'battery2', 'home', 'axpert', 'history'].forEach((k) => { if (!c[k] || typeof c[k] !== 'object') c[k] = {}; });
    if (!c.axpert.lock || typeof c.axpert.lock !== 'object') c.axpert.lock = {};
    ['loads', 'indicators', 'inverters'].forEach((k) => { if (!Array.isArray(c[k])) c[k] = []; });
    c.inverters.forEach((v) => { ['phase', 'battery', 'home'].forEach((k) => { if (!v[k] || typeof v[k] !== 'object') v[k] = {}; }); if (!Array.isArray(v.mppt)) v.mppt = []; if (!Array.isArray(v.loads)) v.loads = []; });
    ['controls', 'switches', 'readings'].forEach((k) => { if (!Array.isArray(c.axpert[k])) c.axpert[k] = []; });
    if (!Array.isArray(c.history.series)) c.history.series = [];
    c.economy = Object.assign({}, c.economy || {}); c.economy.export = Object.assign({}, c.economy.export || {}); c.economy.bill = Object.assign({}, c.economy.bill || {});
    ['history', 'rules'].forEach((k) => { if (!Array.isArray(c.economy.bill[k])) c.economy.bill[k] = []; });
    if (c.tri && typeof c.tri === 'object' && c.tri.zones && !Array.isArray(c.tri.zones)) c.tri.zones = Object.keys(c.tri.zones).sort().map((k) => c.tri.zones[k]);
    this._config = c; this._ensurePicker(); this._syncOpen(); this._render();
    /* se Home Assistant ha passato la connessione prima della configurazione, le stimate non erano state caricate */
    if (this._hass && this._est == null) this._estLoad();
  }
  set hass(h) {
    const first = !this._hass; this._hass = h; if (!this._config) return; if (first) this._estLoad();
    if (first) this._render(); else this.shadowRoot.querySelectorAll('ha-entity-picker').forEach((p) => { p.hass = h; });
  }
  async _estLoad() {
    if (!this._hass || !this._config) return; let v = null; try { const r = await this._hass.callWS({ type: 'frontend/get_user_data', key: fvBillKey(this._config) }); v = r && r.value; } catch (x) { v = null; }
    this._est = v && Array.isArray(v.items) ? v.items.filter((h) => h && h.from && h.to) : []; if (this._open && this._open.has('eco')) this._render();
  }
  async _estSave() { try { await this._hass.callWS({ type: 'frontend/set_user_data', key: fvBillKey(this._config), value: { v: 1, items: this._est || [] } }); } catch (x) { /* archivio non disponibile */ } }
  /* modificando una bolletta stimata diventa una bolletta inserita a mano (con l'importo reale) e lascia l'archivio automatico */
  _estEdit(el) {
    const j = +el.dataset.est; const h = (this._est || [])[j]; if (!h) return; const f = el.dataset.f; const o = { from: h.from, to: h.to, kwh: h.kwh, total: h.total };
    o[f] = f === 'from' || f === 'to' ? el.value : (el.value === '' ? '' : Number(el.value)); if (!o.from || !o.to) return;
    const arr = this._arr('economy.bill.history'); arr.push(o); const mxh = (this._get('economy.bill') || {}).period === 'mo' ? 12 : 6; while (arr.length > mxh) arr.shift();
    this._est.splice(j, 1); this._estSave(); this._emit(); this._render();
  }
  async _ensurePicker() {
    if (customElements.get('ha-entity-picker') || this._tried) return; this._tried = true;
    try { const helpers = await window.loadCardHelpers(); const c = await helpers.createCardElement({ type: 'entities', entities: [] }); await c.constructor.getConfigElement(); } catch (err) { /* campo di testo */ }
    if (customElements.get('ha-entity-picker')) { this._syncOpen(); this._render(); }
  }
  _emit() { this._emitted = JSON.stringify(this._config); this.dispatchEvent(new CustomEvent('config-changed', { detail: { config: JSON.parse(this._emitted) }, bubbles: true, composed: true })); }

  _get(path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), this._config); }
  _setPath(path, v) {
    if (['loads_pct', 'ups_pct', 't3_pct', 'unmonitored_pct', 'ups_unmonitored_pct'].includes(path) && this._config && (this._config.loads_pct_total != null || this._config.unmonitored_pct_total != null)) {
      const P = fvPct(this._config); const m = { loads_pct: P.l, ups_pct: P.u, t3_pct: P.t, unmonitored_pct: P.nl, ups_unmonitored_pct: P.nu };
      Object.keys(m).forEach((k) => { if (this._config[k] == null || this._config[k] === '') this._config[k] = m[k]; }); delete this._config.loads_pct_total; delete this._config.unmonitored_pct_total;
    }
    const parts = path.split('.'); let o = this._config;
    for (let i = 0; i < parts.length - 1; i++) { const k = parts[i]; if (o[k] == null) o[k] = /^\d+$/.test(parts[i + 1]) ? [] : {}; o = o[k]; }
    const last = parts[parts.length - 1]; const empty = v === '' || v == null || (typeof v === 'number' && isNaN(v));
    if (empty) delete o[last]; else o[last] = v;
  }
  _arr(path) { const parts = path.split('.'); let o = this._config; for (let i = 0; i < parts.length; i++) { const k = parts[i]; if (o[k] == null) o[k] = i === parts.length - 1 || /^\d+$/.test(parts[i + 1]) ? [] : {}; o = o[k]; } return o; }

  _field(e) {
    const el = e.composedPath()[0]; if (el && el.dataset && el.dataset.est !== undefined) { if (e.type === 'change') this._estEdit(el); return; }
    if (!el || !el.dataset || !el.dataset.p || !this._config) return;
    if (el.tagName === 'HA-ENTITY-PICKER') return; const kind = el.dataset.k; const p = el.dataset.p;
    if (kind === 'num') this._setPath(p, el.value === '' ? '' : Number(el.value));
    else if (kind === 'bool') this._setPath(p, el.checked ? true : '');
    else if (kind === 'boolf') this._setPath(p, el.checked ? '' : false);
    else if (kind === 'list') { const on = Array.from(this.shadowRoot.querySelectorAll(`input[data-p="${p}"]`)).filter((i) => i.checked).map((i) => i.dataset.v); this._setPath(p, on.length ? on : ''); }
    else if (kind === 'text' && el.type === 'color') { if (e.type !== 'change') return; this._setPath(p, el.value); }
    else { if (e.type === 'change' && el.type === 'text' && false) return; this._setPath(p, el.value); }
    if (p === 'mppt_bands.preset' && Array.isArray((this._get('mppt_bands') || {}).bands)) this._setPath('mppt_bands.bands', fvMbPreset(+el.value || 4).map((x) => ({ to: x.to, color: x.color, name: this._t(x.name) })));
    if (p === 'economy.bill.sched' || p === 'economy.bill.type') { const bb = this._get('economy.bill') || {}; if (bb.sched === 'c') this._setPath('economy.bill.rules', fvBillStd(bb.type || 'fixed').map((r) => Object.assign({}, r, { b: String(r.b) }))); }
    this._emit();
    if (el.dataset.re) { this._syncOpen(); this._render(); }
  }
  _click(e) {
    const b = e.composedPath()[0]; const dl = b && b.closest ? b.closest('[data-estdel]') : null; if (dl) { (this._est || []).splice(+dl.dataset.estdel, 1); this._estSave(); this._render(); return; }
    const tb = b && b.closest ? b.closest('[data-axt]') : null; if (tb) { this._axt = +tb.dataset.axt; this._syncOpen(); this._render(); return; }
    const mbc = b && b.closest ? b.closest('[data-mbcopy]') : null; if (mbc) { const m = this._config.mppt_bands = Object.assign({}, this._config.mppt_bands || {}); m.bands = fvMbPreset(m.preset || 4).map((x) => ({ to: x.to, color: x.color, name: this._t(x.name) })); this._emit(); this._syncOpen(); this._render(); return; }
    const el = b && b.closest ? b.closest('[data-ea]') : null; if (!el || el.disabled) return;
    const a = el.dataset.ea; const path = el.dataset.arr; const idx = +el.dataset.idx; const arr = this._arr(path);
    const dflt = { bands: { to: 100, color: '#2ee87a', name: '' }, loads: { entity: '', icon: 'bolt' }, indicators: { entity: '', color: '#5fd0ff' }, thresholds: { value: '', color: '#ffb43a' }, controls: { entity: '' }, switches: { entity: '', icon: 'bolt' }, readings: { entity: '' }, series: { entity: '' }, sub_loads: { name: '', entity: '' }, rules: { b: '0', d: 'wd', a: 8, z: 19 }, history: { from: '', to: '', kwh: '', total: '' } };
    const key = path.split('.').pop(); const max = (path === 'three_phase.loads' ? (this._config.mode === 'tri' ? FV_MAX_T3_TRI : FV_MAX_T3) : /^inverters\.\d+\.ups\.loads$/.test(path) ? FV_MAX_UPS_INV : path === 'ups.loads' ? FV_MAX_UPS : /^tri\./.test(path) && key === 'loads' ? FV_MAX_ZONE : path === 'mppt_bands.bands' ? FV_MAX_MB : key === 'loads' && path.indexOf('inverters.') === 0 ? FV_MAX_LOADS_INV : { sub_loads: FV_MAX_SUB, loads: FV_MAX_LOADS, indicators: FV_MAX_IND, series: FV_MAX_SERIES, inverters: FV_MAX_INV, rules: 12, history: 99 }[key]) || 99;
    if (a === 'add') { if (arr.length >= max) return; const o = key === 'inverters' ? { name: '', phase: { entity: '', voltage_entity: '' }, mppt: [{ entity: '' }], battery: { entity: '', soc_entity: '' }, home: { entity: '' }, loads: [] } : Object.assign({}, dflt[key] || { entity: '' }); if (key === 'series') o.color = ['#5fd0ff', '#ffb43a', '#6f9bff', '#2ee87a', '#ff8a5c', '#b28cff'][arr.length % 6]; if (key === 'history') { const bb = this._get('economy.bill') || {}; const n = bb.period === 'mo' ? 1 : 2; const mxTo = [].concat(arr, this._est || []).reduce((m, x) => (x && x.to && x.to > m ? x.to : m), ''); const fr = mxTo ? new Date(mxTo + 'T00:00:00') : fvBillPer(bb, new Date()).s; o.from = fvIso(fr); o.to = fvIso(fvAddM(fr, n)); }
      arr.push(o); if (key === 'history') { const mxh = (this._get('economy.bill') || {}).period === 'mo' ? 12 : 6; while (arr.length > mxh) arr.shift(); } this._open.add(path + '.' + (arr.length - 1)); this._open.add(path.split('.').slice(0, -1).join('.') || path); }
    else if (a === 'del') arr.splice(idx, 1);
    else if (a === 'up' && idx > 0) { [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]]; }
    else if (a === 'down' && idx < arr.length - 1) { [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]]; }
    else if (a !== 'add') return;
    this._open = new Set(Array.from(this._open).filter((k) => !new RegExp('^' + path.replace(/\./g, '\\.') + '\\.\\d').test(k) || a === 'add'));
    if (a === 'add') this._open.add(path + '.' + (arr.length - 1));
    this._emit(); this._render();
  }

  _txt(label, p, ph, kind, re) {
    const v = this._get(p);
    ph = ph ? this._t(ph) : ph;
    return `<label>${fvEsc(this._t(label))}<input type="${kind === 'color' ? 'color' : 'text'}" data-p="${p}" data-k="text" ${re ? 'data-re="1"' : ''} value="${fvEsc(v == null ? (kind === 'color' ? ph : '') : v)}" placeholder="${fvEsc(ph || '')}"></label>`;
  }
  _numf(label, p, ph) { const v = this._get(p); if (typeof ph === 'string') ph = this._t(ph); return `<label>${fvEsc(this._t(label))}<input type="number" step="any" data-p="${p}" data-k="num" value="${v == null ? '' : v}" placeholder="${fvEsc(ph == null ? '' : ph)}"></label>`; }
  _chk(label, p, kind, on, re) { return `<label class="chk"><input type="checkbox" data-p="${p}" data-k="${kind}" ${re ? 'data-re="1"' : ''} ${on ? 'checked' : ''}>${fvEsc(this._t(label))}</label>`; }
  /* percentuali: un menu per ogni tipo di carico; in singolo inverter 2 scelte (il ramo, o il ramo con l'altra uscita), in trifase 2 scelte (zona o tutte le zone) e niente UPS */
  _pctEd(c) {
    const md = c.mode === 'multi' ? 'multi' : c.mode === 'tri' ? 'tri' : 'single'; const P = fvPct(c); const h = (t) => '<div class="hint">' + this._t(t) + '</div>';
    if (md === 'tri') return h('Su cosa calcolare le percentuali mostrate. Ogni zona comprende la sua quota dei carichi trifase.') + this._sel('Percentuale delle utenze riferita a', 'loads_pct', [['line', 'Solo la zona'], ['all', 'Tutte le zone']], P.l) + this._sel('Percentuale dei non monitorati riferita a', 'unmonitored_pct', [['line', 'Solo la zona'], ['all', 'Tutte le zone']], P.nl);
    if (md === 'single') {
      const L = [['line', 'Solo il ramo LOAD (Casa)'], ['inv', 'Ramo LOAD + uscita UPS']]; const U = [['line', "Solo l'uscita UPS"], ['inv', 'Uscita UPS + ramo LOAD']];
      return h('Su cosa calcolare le percentuali mostrate.') + this._sel('Percentuale delle utenze LOAD (Casa) riferita a', 'loads_pct', L, P.l) + this._sel('Percentuale delle utenze UPS riferita a', 'ups_pct', U, P.u) + this._sel('Percentuale dei non monitorati LOAD (Casa) riferita a', 'unmonitored_pct', L, P.nl) + this._sel('Percentuale dei non monitorati UPS riferita a', 'ups_unmonitored_pct', U, P.nu);
    }
    const L = [['line', "Solo il ramo LOAD dell'inverter"], ['all', 'Tutti i rami LOAD'], ['inv', 'Ramo LOAD + linea UPS dello stesso inverter'], ['total', 'Tutti i rami LOAD + tutte le linee UPS']];
    const U = [['line', "Solo la linea UPS dell'inverter"], ['all', 'Tutte le linee UPS'], ['inv', 'Linea UPS + ramo LOAD dello stesso inverter'], ['total', 'Tutte le linee UPS + tutti i rami LOAD']];
    return h('Su cosa calcolare le percentuali mostrate. Il ramo LOAD (Casa) comprende la sua quota dei carichi trifase.') + this._sel('Percentuale delle utenze LOAD (Casa) riferita a', 'loads_pct', L, P.l) + this._sel('Percentuale delle utenze UPS riferita a', 'ups_pct', U, P.u) + this._sel('Percentuale dei carichi trifase riferita a', 't3_pct', [['all', 'Tutti i rami LOAD'], ['total', 'Tutti i rami LOAD + tutte le linee UPS']], P.t)
      + this._sel('Percentuale dei non monitorati LOAD (Casa) riferita a', 'unmonitored_pct', L, P.nl) + this._sel('Percentuale dei non monitorati UPS riferita a', 'ups_unmonitored_pct', U, P.nu);
  }
  _sel(label, p, opts, cur, re) { return `<label>${fvEsc(this._t(label))}<select data-p="${p}" data-k="text" ${re ? 'data-re="1"' : ''}>${opts.map(([v, l]) => `<option value="${fvEsc(v)}" ${String(cur == null ? '' : cur) === v ? 'selected' : ''}>${fvEsc(this._t(l))}</option>`).join('')}</select></label>`; }
  _pick(label, p, doms) {
    const v = this._get(p) || '';
    if (customElements.get('ha-entity-picker')) return `<ha-entity-picker data-p="${p}" data-dom="${doms.join(',')}" data-label="${fvEsc(this._t(label))}"></ha-entity-picker>`;
    return `<label>${fvEsc(this._t(label))}<input type="text" list="ents" data-p="${p}" data-k="text" value="${fvEsc(v)}" placeholder="${fvEsc(this._t('dominio.nome_entita'))}"></label>`;
  }
  _bar(path, i, n) { return `<div class="bar"><button type="button" class="b" data-ea="up" data-arr="${path}" data-idx="${i}" ${i === 0 ? 'disabled' : ''}>${this._t('↑ Su')}</button><button type="button" class="b" data-ea="down" data-arr="${path}" data-idx="${i}" ${i === n - 1 ? 'disabled' : ''}>${this._t('↓ Giù')}</button><button type="button" class="b del" data-ea="del" data-arr="${path}" data-idx="${i}">${this._t('Elimina')}</button></div>`; }
  _actEd(base) {
    return '<div class="sub"><h4>' + this._t('Pulsante di comando nel popup') + '</h4>' + this._pick('Entità da comandare (opzionale)', base + '.action_entity', ['switch', 'light', 'input_boolean', 'fan', 'automation', 'script', 'scene', 'button', 'input_button'])
      + '<div class="g2">' + this._txt('Nome del pulsante', base + '.action_name', 'ACCENDI') + this._txt('Nome del pulsante quando è attivo', base + '.action_name_on', 'SPEGNI') + '</div>'
      + '<div class="hint">' + this._t("Nel popup di questa utenza compare un pulsante per accendere o spegnere l'entità scelta (switch, luce, ecc.). Con button, input_button, script e scene il pulsante la avvia soltanto.") + '</div></div>';
  }
  _socEd(base) { return this._txt('Nome del SOC 1 (es. Renault 5)', base + '.soc_name', 'AUTO 1') + this._pick('Carica della seconda auto in % (opzionale)', base + '.soc2_entity', ['sensor', 'input_number', 'number']) + this._txt('Nome del SOC 2', base + '.soc2_name', 'AUTO 2') + this._pick('Carica della terza auto in % (opzionale)', base + '.soc3_entity', ['sensor', 'input_number', 'number']) + this._txt('Nome del SOC 3', base + '.soc3_name', 'AUTO 3') + '<div class="hint">' + this._t("Con più di un SOC il popup mostra una scheda per ciascuno (con il nome che scegli) e sulla tile i valori si alternano ogni 5 secondi con la dicitura AUTO 1, AUTO 2, AUTO 3.") + '</div>'; }
  _det(id, title, body) { return `<details data-id="${id}" ${this._open.has(id) ? 'open' : ''}><summary>${fvEsc(this._t(title))}</summary><div class="tb">${body}</div></details>`; }
  _nm(it, fb) { if (it.name) return it.name; const st = this._hass && it.entity ? this._hass.states[it.entity] : null; return (st && st.attributes.friendly_name) || it.entity || this._t(fb); }

  _ecoEd(c) {
    const e = c.economy || {}; const ex = e.export || {}; const b = e.bill || {}; const type = b.type || 'fixed'; const bands = fvBillBands(type); const BP = 'economy.bill.';
    const sub = (h, body) => `<div class="sub"><h4>${this._t(h)}</h4>${body}</div>`;
    const dt = (label, p) => `<label>${fvEsc(this._t(label))}<input type="date" data-p="${p}" data-k="text" value="${fvEsc(this._get(p) || '')}"></label>`;
    const pr = bands.map((x, i) => this._numf(bands.length > 1 ? this._t('Prezzo {0} (€/kWh)', this._t(x)) : 'Prezzo energia (€/kWh)', BP + 'prices.p' + (i + 1), '0,12')).join('');
    const dOpts = [['wd', 'Lun–Ven'], ['ws', 'Lun–Sab'], ['sat', 'Sabato'], ['sun', 'Domenica e festivi'], ['all', 'Tutti i giorni']];
    const bOpts = bands.slice(0, -1).map((x, i) => [String(i), x]);
    let sch = '';
    if (bands.length > 1) {
      sch = sub('Orari delle fasce', this._sel('Orari', BP + 'sched', [['', 'Standard (ARERA)'], ['c', 'Personalizzati']], b.sched || '', true) + (b.sched === 'c' ? (b.rules || []).map((r, i) => `<div class="sub" style="border-top:1px dashed var(--divider-color,#666)"><div class="g2">${this._sel('Fascia', `${BP}rules.${i}.b`, bOpts, String(r.b == null ? '0' : r.b))}${this._sel('Giorni', `${BP}rules.${i}.d`, dOpts, r.d || 'wd')}</div><div class="g2">${this._numf('Dalle ore', `${BP}rules.${i}.a`, '8')}${this._numf('Alle ore', `${BP}rules.${i}.z`, '19')}</div><div class="bar"><button type="button" class="b del" data-ea="del" data-arr="${BP}rules" data-idx="${i}">${this._t('Elimina')}</button></div></div>`).join('') + `<button type="button" class="b" data-ea="add" data-arr="${BP}rules">${this._t('+ Aggiungi fascia oraria')}</button><div class="hint">${this._t("Orari interi (0–24). Quello che non rientra nelle fasce indicate va all'ultima fascia: {0}. I festivi nazionali contano come domenica.", this._t(bands[bands.length - 1]))}</div>` : `<div class="hint">${type === 'tiers' ? this._t("Standard: F1 lun–ven 8–19; F2 lun–ven 7–8 e 19–23, sabato 7–23; F3 il resto (notte, domenica e festivi).") : type === 'bi' ? this._t('Standard: F1 lun–ven 8–19; F23 il resto (sera, notte, sabato, domenica e festivi).') : this._t('Standard: giorno lun–sab 7–23; notte e festivi il resto.')}</div>`));
    }
    const hs = (b.history || []); const mxh = b.period === 'mo' ? 12 : 6;
    const rowM = (h, i) => `<div class="sub" style="border-top:1px dashed var(--divider-color,#666)"><div class="g2">${dt('Dal', `${BP}history.${i}.from`)}${dt('Al (escluso)', `${BP}history.${i}.to`)}</div><div class="g2">${this._numf('Energia (kWh)', `${BP}history.${i}.kwh`)}${this._numf('Totale da pagare', `${BP}history.${i}.total`)}</div><div class="bar"><button type="button" class="b del" data-ea="del" data-arr="${BP}history" data-idx="${i}">${this._t('Elimina')}</button></div></div>`;
    const estL = (this._est || []).filter((h) => !hs.some((x) => x && x.from && x.to && fvOverlap(x, h)));
    const estRow = (h, j) => `<div class="sub" style="border-top:1px dashed var(--divider-color,#666)"><div class="bar"><span class="b" style="border-style:dashed;color:#5fd0ff;pointer-events:none">${this._t('STIMATA')}</span></div><div class="g2"><label>${fvEsc(this._t('Dal'))}<input type="date" data-est="${j}" data-f="from" value="${fvEsc(h.from)}"></label><label>${fvEsc(this._t('Al (escluso)'))}<input type="date" data-est="${j}" data-f="to" value="${fvEsc(h.to)}"></label></div><div class="g2"><label>${fvEsc(this._t('Energia (kWh)'))}<input type="number" step="any" data-est="${j}" data-f="kwh" value="${fvEsc(h.kwh == null ? '' : h.kwh)}"></label><label>${fvEsc(this._t('Totale da pagare'))}<input type="number" step="any" data-est="${j}" data-f="total" value="${fvEsc(h.total == null ? '' : h.total)}"></label></div><div class="bar"><button type="button" class="b del" data-estdel="${j}">${this._t('Elimina')}</button></div><div class="hint">${this._t("Calcolata in automatico: modificala per inserire l'importo reale.")}</div></div>`;
    const hl = hs.map((h, i) => ({ f: h.from || '9', h: rowM(h, i) })).concat(estL.map((h) => ({ f: h.from, h: estRow(h, this._est.indexOf(h)) }))).sort((a, c2) => (a.f < c2.f ? 1 : -1)).map((r) => r.h).join('');
    const bill = b.enabled ? `<div class="g2">${this._sel('Tipo di contratto', BP + 'type', FV_BILL_TYPES, type, true)}${this._sel('Fatturazione', BP + 'period', [['', 'Bimestrale'], ['mo', 'Mensile']], b.period || '', true)}</div>`
      + dt('Data di partenza del calcolo (inizio di un periodo di fatturazione)', BP + 'start') + `<div class="hint">${this._t("Serve il contatore dell'energia prelevata della Rete (Fonti e casa). Il ricavo dell'energia immessa non fa parte della bolletta.")}</div>`
      + sub('Prezzi', `<div class="g2">${pr}</div>`) + sch
      + sub('Altre voci', `<div class="g2">${this._numf('Rete e oneri (€/kWh)', BP + 'network', '0,044939')}${this._numf('Accisa (€/kWh)', BP + 'excise', '0,0227')}</div><div class="g2">${this._numf('Quota fissa (€/mese)', BP + 'fixed_month')}${this._numf('IVA (%)', BP + 'vat', '10')}</div><div class="g3">${this._numf('Potenza impegnata (kW)', BP + 'power_kw', '3')}${this._numf('Quota potenza (€/kW al mese)', BP + 'power_price')}${this._numf('Canone TV (€/anno, 10 rate gen–ott)', BP + 'tv_year', '90')}</div>`)
      + sub('Storico bollette', `<div class="hint">${this._t('Massimo {0} bollette (un anno).', mxh)}</div><div class="hint">${this._t("A fine periodo la bolletta viene aggiunta da sola come STIMATA; quando vuoi, modificala con l'importo reale.")}</div>${hl}<button type="button" class="b" data-ea="add" data-arr="${BP}history">${this._t('+ Aggiungi bolletta')}</button>`) : '';
    return sub('Ricavo energia immessa', this._chk('Mostra ricavo energia immessa', 'economy.export.enabled', 'bool', !!ex.enabled, true) + (ex.enabled ? `<div class="g2">${this._txt('Valuta', 'economy.currency', '€')}${this._numf('Prezzo energia immessa in rete (€/kWh)', 'economy.export.price', '0,11')}</div><div class="hint">${this._t("Serve il contatore dell'energia immessa nella Rete (Fonti e casa). Sotto il cerchio Rete compaiono i kWh immessi oggi e nel popup della Rete il ricavo.")}</div>` : ''))
      + sub('Calcolo bolletta', this._chk('Mostra il calcolo della bolletta', BP + 'enabled', 'bool', !!b.enabled, true) + bill);
  }
  _render() {
    const c = this._config; if (!c) return; const h = this._hass; const hasPicker = !!customElements.get('ha-entity-picker');
    const P = ['sensor', 'input_number', 'number'];
    const subEd = (base, l) => { const sl = Array.isArray(l.sub_loads) ? l.sub_loads : [];
      const items = sl.map((x, j) => this._det(`${base}.sub_loads.${j}`, `${j + 1} · ${this._nm(x || {}, 'da configurare')}`, this._pick('Potenza del sottocarico (W o kW)', `${base}.sub_loads.${j}.entity`, P) + this._txt('Nome', `${base}.sub_loads.${j}.name`, 'Nome') + this._actEd(`${base}.sub_loads.${j}`) + this._bar(`${base}.sub_loads`, j, sl.length))).join('');
      return `<div class="sub"><h4>${this._t('Sottocarichi ({0}/{1})', sl.length, FV_MAX_SUB)}</h4><div class="hint">${this._t("Dettagliano questa utenza: sul quadrato appare un pulsante che apre l'elenco dei sottocarichi con il loro storico.")}</div>${items}<div class="bar"><button type="button" class="b pri" data-ea="add" data-arr="${base}.sub_loads" ${sl.length >= FV_MAX_SUB ? 'disabled' : ''}>${this._t("+ Aggiungi sottocarico")}</button></div></div>`; };
    const add = (path, label, n, max) => `<div class="bar"><button type="button" class="b pri" data-ea="add" data-arr="${path}" ${n >= max ? 'disabled' : ''}>${this._t(label)}</button></div>`;
    const src = (k, label, fields) => this._det('src.' + k, label, fields);
    const sources = src('solar', 'Solare', this._pick('Potenza prodotta (W o kW) — con il secondo MPPT compilato è quella dell\'MPPT 1', 'solar.entity', P) + `<div class="g2">${this._txt('Nome', 'solar.name', 'Solare')}${this._txt('Testo sotto il valore', 'solar.sub', 'PV1 + PV2')}</div>` + this._pick('Tensione di stringa (V, opzionale: appare nel grafico)', 'solar.voltage_entity', P) + this._pick('Corrente di stringa (A, opzionale: se vuota la calcolo da potenza / tensione)', 'solar.current_entity', P) + this._pick('Energia prodotta: contatore in kWh (opzionale)', 'solar.energy_entity', P) + this._numf('Potenza di picco delle stringhe di questo MPPT (Wp, opzionale: serve per il rendimento)', 'solar.peak_w', 'es. 3200') + this._pick('Energia prodotta totale di tutti gli MPPT: contatore in kWh (opzionale, con 2 o più MPPT)', 'solar.energy_total_entity', P) + '<div class="hint">' + this._t("Se hai un solo contatore che somma tutti gli MPPT, mettilo qui: sul punto dove le linee si uniscono compare un pallino che apre l'energia per giorno, settimana, mese e anno. Con un solo MPPT usa il campo qui sopra.") + '</div>'
        + [['mppt2', 'Secondo MPPT (opzionale)', 2], ['mppt3', 'Terzo MPPT (opzionale)', 3], ['mppt4', 'Quarto MPPT (opzionale)', 4]].map(([k, w, nn]) => this._det('src.' + k, w, this._pick(this._t('Potenza dell\'MPPT {0} (W o kW)', nn), 'solar.' + k + '.entity', P) + this._txt('Nome', 'solar.' + k + '.name', 'MPPT ' + nn) + this._pick('Tensione di stringa (V, opzionale)', 'solar.' + k + '.voltage_entity', P) + this._pick('Corrente di stringa (A, opzionale)', 'solar.' + k + '.current_entity', P) + this._pick('Energia prodotta: contatore in kWh (opzionale)', 'solar.' + k + '.energy_entity', P) + this._numf('Potenza di picco (Wp, opzionale: serve per il rendimento)', 'solar.' + k + '.peak_w', 'es. 3200') + (k === 'mppt2' ? '<div class="hint">' + this._t("Con più MPPT la card mostra i cerchi affiancati che si uniscono in una sola linea verso l'inverter; il totale solare è la somma (fino a 4 MPPT).") + '</div>' : ''))).join(''))
      + src('grid', 'Rete', this._pick('Potenza prelevata dalla rete (W o kW)', 'grid.entity', P) + this._pick('Energia prelevata dalla rete: contatore in kWh (opzionale)', 'grid.energy_entity', P) + this._pick('Energia immessa in rete: contatore in kWh (opzionale)', 'grid.energy_out_entity', P) + this._pick('Tensione di rete (opzionale)', 'grid.voltage_entity', P) + this._pick('Frequenza di rete in Hz (opzionale, mostrata nel riquadro inverter)', 'grid.frequency_entity', P) + this._txt('Nome', 'grid.name', 'Rete Enel') + (c.mode === 'tri' ? '<div class="sub"><h4>' + this._t('Fasi della rete (inverter trifase, opzionali)') + '</h4>' + [1, 2, 3].map((k) => this._pick(this._t('Potenza prelevata L{0} (W o kW)', k), `grid.l${k}_entity`, P)).join('') + '<div class="hint">' + this._t('Senza il sensore totale la potenza di rete è la somma delle 3 fasi.') + '</div></div>' : '') + this._chk('Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario). L\'immissione in rete è negativa e il grafico la mostra sotto lo zero.', 'grid.import_positive', 'boolf', c.grid.import_positive !== false))
      + src('battery', 'Batteria', this._pick('Potenza della batteria (W o kW)', 'battery.entity', P) + this._pick('Carica della batteria (%)', 'battery.soc_entity', P) + this._pick('Energia in carica: contatore in kWh (opzionale)', 'battery.energy_in_entity', P) + this._pick('Energia in scarica: contatore in kWh (opzionale)', 'battery.energy_out_entity', P) + this._txt('Nome', 'battery.name', 'Batteria 1') + `<div class="g2">${this._numf('Capacità totale del pacco (kWh)', 'battery.capacity_kwh', 'es. 10,24')}${this._numf('Carica residua desiderata (%)', 'battery.min_soc', 20)}</div><div class="hint">${this._t("La capacità è quella di tutto il pacco (somma delle batterie). Con la capacità impostata compare il tempo stimato: in carica, quanto manca al 100 %; in scarica, quanto resta prima della carica residua desiderata.")}</div>`
        + this._chk('Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)', 'battery.charging_positive', 'boolf', c.battery.charging_positive !== false))
      + src('battery2', 'Batteria 2 (opzionale)', this._pick('Potenza della batteria 2 (W o kW)', 'battery2.entity', P) + this._pick('Carica della batteria 2 (%)', 'battery2.soc_entity', P) + this._pick('Energia in carica: contatore in kWh (opzionale)', 'battery2.energy_in_entity', P) + this._pick('Energia in scarica: contatore in kWh (opzionale)', 'battery2.energy_out_entity', P) + this._pick('Energia in carica totale delle due batterie: contatore in kWh (opzionale)', 'battery.energy_total_in_entity', P) + this._pick('Energia in scarica totale delle due batterie: contatore in kWh (opzionale)', 'battery.energy_total_out_entity', P) + '<div class="hint">' + this._t("Se hai un solo contatore che somma le due batterie, mettilo nei due campi «totale»: sul punto dove le linee delle batterie si uniscono compare un pallino che apre l'energia entrata e uscita. Con una sola batteria usa i campi della Batteria 1.") + '</div>' + this._txt('Nome', 'battery2.name', 'Batteria 2')
        + this._chk('Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)', 'battery2.charging_positive', 'boolf', (c.battery2 || {}).charging_positive !== false) + '<div class="hint">' + this._t("Se compilata, la card mostra due cerchi batteria affiancati. Se lasci vuoto ne mostra uno solo.") + '</div>')
      + src('home', 'Casa', this._pick('Consumo della casa (opzionale: se vuoto lo calcolo dai flussi)', 'home.entity', P) + this._pick('Energia consumata: contatore in kWh (opzionale)', 'home.energy_entity', P) + this._txt('Nome', 'home.name', 'Casa'));
    const loads = (c.loads || []).map((l, i) => this._det('loads.' + i, `${i + 1} · ${this._nm(l, 'da configurare')}`,
      this._pick('Potenza dell\'utenza (W o kW)', `loads.${i}.entity`, P) + this._pick('Energia consumata: contatore in kWh (opzionale)', `loads.${i}.energy_entity`, P) + `<div class="g2">${this._txt('Nome', `loads.${i}.name`, 'Nome')}${this._sel('Icona', `loads.${i}.icon`, FV_ICONS, l.icon || 'bolt', 1)}</div>`
      + this._txt('Testo sotto il nome (opzionale)', `loads.${i}.sub`, 'es. CLIMA') + this._pick('…oppure entità da mostrare sotto il nome (es. umidità)', `loads.${i}.sub_entity`, ['sensor', 'binary_sensor', 'input_number', 'number']) + (l.icon === 'car' ? this._pick('Carica dell\'auto in % (per auto / wallbox, opzionale: appare sopra e nel grafico)', `loads.${i}.soc_entity`, P) + this._socEd(`loads.${i}`) : '') + this._actEd(`loads.${i}`) + subEd('loads.' + i, l) + this._bar('loads', i, c.loads.length))).join('');
    const inds = (c.indicators || []).map((it, i) => {
      const th = (it.thresholds || []).map((r, k) => `<div class="thr">${this._numf('Da questo valore in su', `indicators.${i}.thresholds.${k}.value`, '')}${this._txt('Colore', `indicators.${i}.thresholds.${k}.color`, '#ffb43a', 'color')}<button type="button" class="b del" data-ea="del" data-arr="indicators.${i}.thresholds" data-idx="${k}">✕</button></div>`).join('');
      return this._det('indicators.' + i, `${i + 1} · ${this._nm(it, 'da configurare')}`,
        this._pick('Entità', `indicators.${i}.entity`, P) + `<div class="g2">${this._txt('Nome', `indicators.${i}.name`, 'Nome')}${this._txt('Unità (vuoto = quella dell\'entità)', `indicators.${i}.unit`, '')}</div>`
        + `<div class="g3">${this._numf('Minimo della barra', `indicators.${i}.min`, 0)}${this._numf('Massimo della barra', `indicators.${i}.max`, 100)}${this._numf('Decimali', `indicators.${i}.decimals`, 'auto')}</div>`
        + `<div class="sub"><h4>${this._t("Colori e soglie")}</h4>${this._txt('Colore di base (sotto la prima soglia)', `indicators.${i}.color`, '#5fd0ff', 'color')}${th || '<div class="hint">' + this._t("Nessuna soglia: l'indicatore resta sempre del colore di base.") + '</div>'}
        <div class="bar"><button type="button" class="b pri" data-ea="add" data-arr="indicators.${i}.thresholds">${this._t("+ Aggiungi soglia")}</button></div>${this._chk('Disattiva le soglie di questo indicatore (le righe restano salvate)', `indicators.${i}.thresholds_off`, 'bool', !!it.thresholds_off)}
        <div class="hint">${this._t("Ogni soglia vale «da questo valore in su». Le soglie si possono mettere in qualsiasi ordine e quante ne vuoi.")}</div></div>` + this._bar('indicators', i, c.indicators.length));
    }).join('');
    const ax = c.axpert || {}; const lk = ax.lock || {};
    const axl = (b, ax) => ({
      ctl: (ax.controls || []).map((it, i) => this._det(b + '.controls.' + i, `${i + 1} · ${this._nm(it, 'da configurare')}`, this._pick('Entità (select o number)', `${b}.controls.${i}.entity`, ['select', 'input_select', 'number', 'input_number']) + this._txt('Nome', `${b}.controls.${i}.name`, 'Nome')
        + this._sel('Aspetto (per le select)', `${b}.controls.${i}.display`, [['', 'Automatico (3 opzioni o meno: pulsanti, altrimenti elenco)'], ['segments', 'Pulsanti'], ['dropdown', 'Elenco a discesa']], it.display || '') + this._bar(b + '.controls', i, ax.controls.length))).join(''),
      sws: (ax.switches || []).map((it, i) => this._det(b + '.switches.' + i, `${i + 1} · ${this._nm(it, 'da configurare')}`, this._pick('Entità', `${b}.switches.${i}.entity`, ['switch', 'input_boolean', 'light', 'fan']) + `<div class="g2">${this._txt('Nome', `${b}.switches.${i}.name`, 'Nome')}${this._sel('Icona', `${b}.switches.${i}.icon`, FV_ICONS, it.icon || 'bolt')}</div>` + this._bar(b + '.switches', i, ax.switches.length))).join(''),
      rds: (ax.readings || []).map((it, i) => this._det(b + '.readings.' + i, `${i + 1} · ${this._nm(it, 'da configurare')}`, this._pick('Entità', `${b}.readings.${i}.entity`, ['sensor', 'binary_sensor', 'input_number', 'number']) + `<div class="g2">${this._txt('Nome', `${b}.readings.${i}.name`, 'Nome')}${this._numf('Decimali', `${b}.readings.${i}.decimals`, 'auto')}</div>` + this._bar(b + '.readings', i, ax.readings.length))).join(''),
    });
    const axMulti = c.mode === 'multi' && (c.inverters || []).length > 0; const axT = axMulti ? Math.min(this._axt || 0, c.inverters.length - 1) : 0; const axB = axMulti ? 'inverters.' + axT + '.axpert' : 'axpert';
    const axO = axMulti ? Object.assign({ controls: [], switches: [], readings: [] }, c.inverters[axT].axpert || {}) : ax; ['controls', 'switches', 'readings'].forEach((k) => { if (!Array.isArray(axO[k])) axO[k] = []; });
    const axHas = (o) => ['controls', 'switches', 'readings'].some((k) => (o && Array.isArray(o[k]) ? o[k] : []).some((x) => x && x.entity));
    const axTop = axMulti ? `<div class="hint">${this._t("Scegli l'inverter: ognuno ha le sue impostazioni, i suoi interruttori e le sue letture. La password è una sola per tutti.")}</div><div class="bar">${c.inverters.map((v, k) => { const o = Object.assign({}, v.axpert || {}); const nv = ['controls', 'switches', 'readings'].reduce((a, q) => a + (Array.isArray(o[q]) ? o[q].length : 0), 0); return `<button type="button" class="b${k === axT ? ' pri' : ''}" data-axt="${k}">${fvEsc(v.name || this._t('Inverter {0}', k + 1))} · ${this._t(nv === 1 ? '{0} voce' : '{0} voci', nv)}${axHas(o) ? ' ●' : ''}</button>`; }).join('')}</div>` : '';
    const axSt = axMulti ? `<div class="hint" style="color:${axHas(axO) ? '#34d399' : '#c9a227'}">${this._t(axHas(axO) ? 'Il riquadro {0} è cliccabile e apre queste impostazioni.' : 'Il riquadro {0} non è cliccabile: aggiungi almeno una voce con la sua entità.', (c.inverters[axT].name || this._t('Inverter {0}', axT + 1)).toUpperCase())}</div>` : '';
    const gax = axl(axB, axO); const ctl = gax.ctl; const sws = gax.sws; const rds = gax.rds;
    const hs = c.history || {};
    const ser = (hs.series || []).map((it, i) => this._det('history.series.' + i, `${i + 1} · ${this._nm(it, 'da configurare')}`, this._pick('Entità (W o kW)', `history.series.${i}.entity`, P) + `<div class="g2">${this._txt('Nome', `history.series.${i}.name`, 'Nome')}${this._txt('Colore', `history.series.${i}.color`, '#5fd0ff', 'color')}</div>` + this._bar('history.series', i, hs.series.length))).join('');
    const rg = hs.ranges || ['24h', '7g', '30g'];
    const datalist = !hasPicker && h ? `<datalist id="ents">${Object.keys(h.states).sort().map((i) => `<option value="${fvEsc(i)}"></option>`).join('')}</datalist>` : '';
    /* uscita UPS (backup): abilitazione, sensore, energia e utenze proprie (ognuna con i suoi sottocarichi) */
    const loadEd = (base, l, k, n, arrPath) => this._det(`${base}`, `${k + 1} · ${this._nm(l, 'da configurare')}`, this._pick('Potenza dell\'utenza (W o kW)', `${base}.entity`, P) + this._pick('Energia consumata: contatore in kWh (opzionale)', `${base}.energy_entity`, P) + `<div class="g2">${this._txt('Nome', `${base}.name`, 'Nome')}${this._sel('Icona', `${base}.icon`, FV_ICONS, l.icon || 'bolt', 1)}</div>` + this._actEd(base) + subEd(base, l) + this._bar(arrPath, k, n));
    const upsEd = (b, u, mx, i) => {
      const ul = Array.isArray(u.loads) ? u.loads : []; const on = !!u.enabled;
      const body = this._chk('Abilita l\'uscita UPS (backup) dell\'inverter', b + '.enabled', 'bool', on, true) + (on ? this._txt('Nome', b + '.name', i == null ? 'UPS' : this._t('UPS {0}', i + 1)) + this._pick("Potenza dell'uscita UPS (W o kW)", b + '.entity', P) + this._pick("Energia dell'uscita UPS: contatore in kWh (opzionale)", b + '.energy_entity', P)
        + '<div class="hint">' + this._t('La differenza tra il sensore dell\'uscita UPS e la somma delle sue utenze diventa «Carichi non monitorati». Senza sensore la potenza UPS è la somma delle utenze. Il riquadro inverter mostra LOAD + UPS; se la casa non ha il suo sensore la calcolo togliendo l\'UPS.') + '</div>'
        + `<div class="sub"><h4>${this._t('Utenze UPS ({0}/{1})', ul.length, mx)}</h4>${ul.map((l, k) => loadEd(`${b}.loads.${k}`, l, k, ul.length, b + '.loads')).join('')}${add(b + '.loads', '+ Aggiungi utenza UPS', ul.length, mx)}</div>` : '');
      return `<div class="sub"><h4>${this._t('Uscita UPS (backup)')}</h4>${body}</div>`;
    };
    const invs = (c.inverters || []).map((v, i) => {
      const b = 'inverters.' + i; const ph = v.phase || {}; const bt = v.battery || {}; const nl = (v.loads || []).length; const va = Object.assign({ controls: [], switches: [], readings: [] }, v.axpert || {}); const ia = axl(b + '.axpert', va);
      const mp = (j) => this._det(b + '.mppt' + j, this._t(j ? 'MPPT {0} (opzionale)' : 'MPPT {0}', j + 1), this._pick('Potenza (W o kW)', `${b}.mppt.${j}.entity`, P) + this._pick('Tensione di stringa (V, opzionale)', `${b}.mppt.${j}.voltage_entity`, P) + this._pick('Corrente di stringa (A, opzionale: se vuota la calcolo da potenza / tensione)', `${b}.mppt.${j}.current_entity`, P) + this._pick('Energia prodotta: contatore in kWh (opzionale)', `${b}.mppt.${j}.energy_entity`, P) + this._numf('Potenza di picco (Wp, opzionale: serve per il rendimento)', `${b}.mppt.${j}.peak_w`, 'es. 3200') + this._txt('Nome', `${b}.mppt.${j}.name`, 'MPPT ' + (j + 1)));
      const ls = (v.loads || []).map((l, k) => this._det(`${b}.loads.${k}`, `${k + 1} · ${this._nm(l, 'da configurare')}`, this._pick('Potenza dell\'utenza (W o kW)', `${b}.loads.${k}.entity`, P) + this._pick('Energia consumata: contatore in kWh (opzionale)', `${b}.loads.${k}.energy_entity`, P) + `<div class="g2">${this._txt('Nome', `${b}.loads.${k}.name`, 'Nome')}${this._sel('Icona', `${b}.loads.${k}.icon`, FV_ICONS, l.icon || 'bolt', 1)}</div>` + (l.icon === 'car' ? this._pick('Carica dell\'auto in % (per auto / wallbox, opzionale)', `${b}.loads.${k}.soc_entity`, P) + this._socEd(`${b}.loads.${k}`) : '') + this._actEd(`${b}.loads.${k}`) + subEd(b + '.loads.' + k, l) + this._bar(b + '.loads', k, nl))).join('');
      return this._det('inverters.' + i, `${i + 1} · ${v.name || this._t('Inverter {0}', i + 1)}`,
        this._txt('Nome', `${b}.name`, this._t('Inverter {0}', i + 1))
        + `<div class="sub"><h4>${this._t("Fase di rete")}</h4>${this._pick('Potenza della fase (W o kW)', `${b}.phase.entity`, P) + this._pick('Energia prelevata dalla rete: contatore in kWh (opzionale)', `${b}.phase.energy_entity`, P) + this._pick('Energia immessa in rete: contatore in kWh (opzionale)', `${b}.phase.energy_out_entity`, P)}${this._pick('Tensione della fase (opzionale)', `${b}.phase.voltage_entity`, P)}${this._txt('Nome', `${b}.phase.name`, this._t('Fase L{0}', i + 1))}${this._chk('Potenza positiva = prelievo dalla rete (togli la spunta se il tuo sensore è al contrario: l\'immissione in rete diventa negativa nel grafico)', `${b}.phase.import_positive`, 'boolf', ph.import_positive !== false)}</div>`
        + `<div class="sub"><h4>${this._t("Solare (MPPT)")}</h4>${mp(0)}${mp(1)}${mp(2)}${mp(3)}</div>`
        + `<div class="sub"><h4>${this._t("Batteria")}</h4>${this._pick('Potenza della batteria (W o kW)', `${b}.battery.entity`, P)}${this._pick('Carica della batteria (%)', `${b}.battery.soc_entity`, P) + this._pick('Energia in carica: contatore in kWh (opzionale)', `${b}.battery.energy_in_entity`, P) + this._pick('Energia in scarica: contatore in kWh (opzionale)', `${b}.battery.energy_out_entity`, P)}${this._txt('Nome', `${b}.battery.name`, this._t('Batteria {0}', i + 1))}<div class="g2">${this._numf('Capacità (kWh)', `${b}.battery.capacity_kwh`, 'es. 5,12')}${this._numf('Carica residua desiderata (%)', `${b}.battery.min_soc`, 20)}</div>${this._chk('Potenza positiva = in carica (togli la spunta se il tuo sensore è al contrario)', `${b}.battery.charging_positive`, 'boolf', bt.charging_positive !== false)}</div>`
        + `<div class="sub"><h4>${this._t("Uscita inverter")}</h4>${this._pick("Potenza in uscita dell'inverter (opzionale: se vuoto la calcolo dai flussi)", `${b}.output.entity`, P)}</div>`
        + `<div class="sub"><h4>${this._t("Casa")}</h4>${this._pick('Consumo della casa (opzionale: se vuoto lo calcolo dai flussi)', `${b}.home.entity`, P) + this._pick('Energia consumata: contatore in kWh (opzionale)', `${b}.home.energy_entity`, P)}${this._txt('Nome', `${b}.home.name`, this._t('Casa {0}', i + 1))}</div>`
        + `<div class="sub"><h4>${this._t('Utenze ({0}/{1})', nl, FV_MAX_LOADS_INV)}</h4>${ls}${add(b + '.loads', '+ Aggiungi utenza', nl, FV_MAX_LOADS_INV)}</div>`
        + upsEd(b + '.ups', v.ups || {}, FV_MAX_UPS_INV, i)
        + this._bar('inverters', i, c.inverters.length));
    }).join('');
    /* fasce di rendimento MPPT: valgono per tutti gli MPPT */
    const mb = c.mppt_bands || {}; const mbl = Array.isArray(mb.bands) ? mb.bands : null;
    const mbPrev = (mbl || fvMbPreset(mb.preset || 4).map((x) => ({ to: x.to, color: x.color, name: this._t(x.name) }))); let mba = 0;
    const mbRows = mbl ? mbl.map((x, k) => { const fr = k ? (parseFloat(mbl[k - 1].to) || 0) : 0; return `<div class="sub" style="border-top:1px dashed var(--divider-color,#666)"><div class="g3">${this._txt('Colore', `mppt_bands.bands.${k}.color`, '#2ee87a', 'color')}${this._txt('Nome', `mppt_bands.bands.${k}.name`, '')}${this._numf(this._t('Da {0} % fino a (%)', fr), `mppt_bands.bands.${k}.to`, 100)}</div>${this._bar('mppt_bands.bands', k, mbl.length)}</div>`; }).join('') + add('mppt_bands.bands', '+ Aggiungi fascia', mbl.length, FV_MAX_MB)
      : `<div class="hint">${mbPrev.map((x) => { const r = `<span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${fvEsc(x.color)};margin-right:6px"></span>${fvEsc(x.name)} · ${mba}–${x.to} %`; mba = x.to; return r; }).join('<br>')}</div><div class="bar"><button type="button" class="b pri" data-mbcopy="1">${this._t('Personalizza colori, nomi e soglie')}</button></div>`;
    const mbSec = `<div class="hint">${this._t("La metà superiore del bordo di ogni cerchio MPPT diventa un indicatore: rendimento = potenza attuale ÷ potenza di picco dell'MPPT (Wp, nel campo dell'MPPT). Le fasce restano visibili tenui e si accendono fino al rendimento attuale, ognuna col suo colore; la percentuale è scritta nel cerchio.")}</div>`
      + this._chk('Mostra il bordo a fasce sui cerchi MPPT', 'mppt_bands.enabled', 'boolf', mb.enabled !== false, true)
      + this._sel('Numero di fasce', 'mppt_bands.preset', [['', '4 fasce (predefinite)'], ['3', '3 fasce'], ['5', '5 fasce']], mb.preset == null ? '' : String(mb.preset), true) + mbRows;
    /* inverter trifase: uscita (totale e per fase) e 3 zone, una per fase, con le loro utenze */
    const tr = c.tri || {}; const trz = Array.isArray(tr.zones) ? tr.zones : [];
    const triSec = this._det('tri', 'Inverter trifase: uscita e zone', `<div class="hint">${this._t("Un solo inverter trifase: ogni fase d'uscita (L1, L2, L3) alimenta una zona con le sue utenze; i carichi trifase prendono tutte e tre le fasi. Solare, batteria e rete sono nella sezione «Fonti e casa».")}</div>`
      + `<div class="sub"><h4>${this._t('Uscita inverter (opzionale)')}</h4>${this._pick("Potenza totale in uscita (W o kW)", 'tri.output.entity', P)}${[1, 2, 3].map((k) => this._pick(this._t('Potenza in uscita L{0} (W o kW)', k), `tri.output.l${k}_entity`, P)).join('')}<div class="hint">${this._t('Senza sensori l\'uscita di ogni fase è la sua zona più la quota dei carichi trifase.')}</div></div>`
      + [0, 1, 2].map((i) => { const z = trz[i] || {}; const zl = Array.isArray(z.loads) ? z.loads : []; const b = `tri.zones.${i}`; return this._det(b, this._t('Zona {0} · fase L{0}', i + 1) + (z.name ? ' · ' + z.name : ''), this._txt('Nome', b + '.name', this._t('Zona {0}', i + 1)) + this._pick('Consumo della zona (W o kW, opzionale: se vuoto sommo le utenze)', b + '.entity', P) + this._pick('Energia consumata: contatore in kWh (opzionale)', b + '.energy_entity', P)
        + `<div class="sub"><h4>${this._t('Utenze ({0}/{1})', zl.length, FV_MAX_ZONE)}</h4>${zl.map((l, k) => loadEd(`${b}.loads.${k}`, l, k, zl.length, b + '.loads')).join('')}${add(b + '.loads', '+ Aggiungi utenza', zl.length, FV_MAX_ZONE)}</div>`); }).join(''));
    const t3 = c.three_phase || {}; const t3l = t3.loads || [];
    const p3 = (b, lab) => [1, 2, 3].map((k) => this._pick(this._t(lab, k), `${b}.l${k}_entity`, P)).join('');
    const e3 = (b) => [1, 2, 3].map((k) => this._pick(this._t('Energia L{0}: contatore in kWh (opzionale)', k), `${b}.energy_l${k}_entity`, P)).join('');
    const t3ls = t3l.map((l, k) => { const b = 'three_phase.loads.' + k; return this._det(b, `${k + 1} · ${this._nm(l, 'da configurare')}`, `<div class="g2">${this._txt('Nome', `${b}.name`, 'Nome')}${this._sel('Icona', `${b}.icon`, FV_ICONS, l.icon || 'bolt', 1)}</div>` + this._pick('Potenza totale (W o kW)', `${b}.entity`, P) + p3(b, 'Potenza L{0} (opzionale)') + this._pick('Energia totale: contatore in kWh (opzionale)', `${b}.energy_entity`, P) + e3(b) + this._bar('three_phase.loads', k, t3l.length)); }).join('');
    const M3 = c.mode === 'tri' ? FV_MAX_T3_TRI : FV_MAX_T3;
    const t3sec = this._det('three_phase', this._t('Carichi trifase ({0}/{1})', t3l.length, M3), '<div class="hint">' + (c.mode === 'tri' ? this._t("Carichi sull'uscita trifase dell'inverter (prendono L1, L2 e L3).") + ' ' : '') + (c.mode === 'tri' ? this._t('Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.') : '') + this._t(c.mode === 'tri' ? '' : 'Carichi alimentati da tutte e 3 le fasi (L1 = inverter 1, L2 = inverter 2, L3 = inverter 3): servono 3 inverter. Regola: se imposti sia il totale sia le singole fasi, la card usa le fasi (calcolo più preciso). Potenza: senza sensori sommo i carichi qui sotto. Energia di una fase: se manca il suo contatore la ricavo dal contatore energia totale; se manca anche quello la stimo calcolando dalla potenza.') + '</div>'
      + `<div class="sub"><h4>${this._t('Potenza ed energia totali (opzionali)')}</h4>${this._txt('Nome', 'three_phase.name', 'Carichi trifase')}${this._pick('Potenza totale (un sensore)', 'three_phase.entity', P)}${p3('three_phase', 'Potenza L{0} (opzionale)')}${this._pick('Energia totale: contatore in kWh (opzionale)', 'three_phase.energy_entity', P)}${e3('three_phase')}</div>`
      + `<div class="sub"><h4>${this._t('Carichi ({0}/{1})', t3l.length, M3)}</h4>${t3ls || '<div class="hint">' + this._t('Nessun carico trifase. Il cerchio compare anche senza carichi, se imposti il sensore totale o i 3 sensori di fase.') + '</div>'}${add('three_phase.loads', '+ Aggiungi carico trifase', t3l.length, M3)}</div>`);
    this.shadowRoot.innerHTML = `<style>${FV_ED_CSS}</style><div class="ed ${c.mode === 'multi' ? 'multi' : c.mode === 'tri' ? 'tri' : 'single'}">
      ${this._det('g', 'Generale', this._sel('Lingua', 'language', FV_LANG_OPTS, c.language || '', true) + `<div class="g2">${this._txt('Titolo', 'title', 'Fotovoltaico')}${this._txt('Sopra il titolo', 'subtitle', 'ENERGIA')}</div>` + this._sel('Modalità', 'mode', [['', 'Singolo inverter'], ['multi', 'Multi inverter (fino a 3, uno per fase)'], ['tri', 'Inverter trifase (3 zone, una per fase, + uscita trifase)']], c.mode || '', true) + '<div class="hint">' + this._t("Multi inverter: ogni inverter ha la sua fase di rete, i suoi MPPT, la sua batteria e le sue utenze. La sezione «Rete» resta quella della rete totale (se vuota la calcolo sommando le fasi).") + '</div>' + (c.mode === 'multi' ? this._chk('Batteria unica collegata a più inverter: la capacità totale e la carica residua desiderata si impostano solo nel primo inverter (per i tempi di carica/scarica uso quella capacità; le potenze le sommo da tutti gli inverter)', 'shared_battery', 'bool', !!c.shared_battery, true) : '') + this._pctEd(c))}
      ${this._det('src', 'Fonti e casa', sources)}
      ${this._det('loads', this._t('Utenze ({0}/{1})', (c.loads || []).length, FV_MAX_LOADS), (loads || '<div class="hint">' + this._t('Nessuna utenza. Ne puoi aggiungere fino a {0}: ognuna ha la sua linea animata e la sua quota sul consumo.', FV_MAX_LOADS) + '</div>') + add('loads', '+ Aggiungi utenza', (c.loads || []).length, FV_MAX_LOADS))}
      ${this._det('inverters', this._t('Inverter ({0}/{1})', (c.inverters || []).length, FV_MAX_INV), (invs || '<div class="hint">' + this._t('Nessun inverter. Aggiungine fino a {0} (uno per fase).', FV_MAX_INV) + '</div>') + add('inverters', '+ Aggiungi inverter', (c.inverters || []).length, FV_MAX_INV))}
      ${t3sec}
      ${this._det('ups', 'Uscita UPS (backup)', upsEd('ups', c.ups || {}, FV_MAX_UPS, null))}
      ${triSec}
      ${this._det('mb', 'Fasce di rendimento MPPT', mbSec)}
      ${this._det('indicators', this._t('Indicatori ({0}/{1})', (c.indicators || []).length, FV_MAX_IND), this._sel('Aspetto', 'indicators_look', [['', 'Anello'], ['tiles', 'Tessere con barra'], ['barsT', 'Barra a soglie visibili'], ['ringT', 'Anello a soglie visibili']], c.indicators_look || '') + (inds || '<div class="hint">' + this._t('Nessun indicatore. Ne puoi aggiungere fino a {0} (3 file da 6 su schermo largo). Toccandoli la card mostra lo storico a 24 ore e 7 giorni.', FV_MAX_IND) + '</div>') + add('indicators', '+ Aggiungi indicatore', (c.indicators || []).length, FV_MAX_IND))}
      ${this._det('axpert', 'Inverter: impostazioni, interruttori, letture', axTop + `<div class="g2">${this._txt('Titolo', axB + '.title', axMulti ? this._t('Inverter {0}', axT + 1) : 'Inverter')}${this._txt('Titolo delle letture', axB + '.readings_title', axMulti ? this._t('Inverter FV {0}', axT + 1) : 'Inverter FV')}</div>${axSt}
        <div class="sub"><h4>${this._t("Impostazioni (select / number)")}</h4>${ctl}${add(axB + '.controls', '+ Aggiungi impostazione', 0, 99)}</div>
        <div class="sub"><h4>${this._t("Interruttori")}</h4>${sws}${add(axB + '.switches', '+ Aggiungi interruttore', 0, 99)}</div>
        <div class="sub"><h4>${this._t("Letture (Inverter FV)")}</h4>${rds}${add(axB + '.readings', '+ Aggiungi lettura', 0, 99)}</div>
        <div class="sub"><h4>${this._t("Password")}</h4>${this._chk('Proteggi con password', 'axpert.lock.enabled', 'bool', !!lk.enabled, true)}
          ${lk.enabled ? `<div class="g2">${this._txt('Password (solo cifre)', 'axpert.lock.pin', '1234')}${this._numf('Si riblocca dopo (secondi)', 'axpert.lock.seconds', 30)}</div>${this._chk('Proteggi le impostazioni', 'axpert.lock.protect_controls', 'boolf', lk.protect_controls !== false)}${this._chk('Proteggi gli interruttori', 'axpert.lock.protect_switches', 'boolf', lk.protect_switches !== false)}
          <div class="hint">${this._t("Una sola password sblocca tutto per il tempo indicato. Serve a evitare i tocchi involontari: la password resta scritta nella configurazione della plancia, quindi non è una protezione di sicurezza.")}</div>` : ''}</div>`)}
      ${this._det('history', 'Storico potenze', `<div class="g2">${this._txt('Titolo', 'history.title', 'STORICO POTENZE')}${this._numf('Altezza del grafico (px)', 'history.height', 260)}</div>
        ${this._sel('Stile', 'history.look', [['', 'Linee'], ['areas', 'Linee con area']], hs.look || '')}
        <div><div class="hint" style="margin-bottom:6px">${this._t("Intervalli selezionabili")}</div><div class="chks">${[['24h', '24 ore'], ['7g', '7 giorni'], ['30g', '30 giorni']].map(([r, l]) => `<label class="chk"><input type="checkbox" data-p="history.ranges" data-k="list" data-v="${r}" ${rg.includes(r) ? 'checked' : ''}>${this._t(l)}</label>`).join('')}</div></div>
        <div class="sub"><h4>${this._t('Serie ({0}/{1})', (hs.series || []).length, FV_MAX_SERIES)}</h4>${ser}${add('history.series', '+ Aggiungi serie', (hs.series || []).length, FV_MAX_SERIES)}</div>`)}
      ${this._det('eco', 'Costi e bolletta', this._ecoEd(c))}
      ${this._det('alerts', 'Allerta entità', `<div class="hint" style="margin-bottom:10px">${this._t("Mostra un triangolo giallo sul cerchio o riquadro dell'entità quando Home Assistant la segnala non disponibile (unavailable), sconosciuta (unknown), vuota o inesistente. Scegli le sezioni da controllare.")}</div><div class="chks">${this._chk('Rete', 'alerts.rete', 'bool', !!(c.alerts && c.alerts.rete))}${this._chk('MPPT', 'alerts.mppt', 'bool', !!(c.alerts && c.alerts.mppt))}${this._chk('Batteria', 'alerts.battery', 'bool', !!(c.alerts && c.alerts.battery))}${this._chk('Casa e utenze', 'alerts.loads', 'bool', !!(c.alerts && c.alerts.loads))}</div>`)}
      ${this._det('info', 'Informazioni', `<div class="hint" style="margin-bottom:10px">${this._t("I contatori di energia (kWh) devono essere sensori con totale che cresce (state_class total_increasing o total), registrati da Home Assistant. Con un contatore configurato, il popup mostra l'energia per giorno, settimana, mese e anno.")}</div><div class="hint">${this._t("Versione installata")}</div><div style="font-size:20px;font-weight:600;padding:2px 0 10px">${fvEsc(FV_VERSION)}</div><div class="hint">${this._t("Se dopo un aggiornamento qui vedi ancora il numero vecchio, la pagina sta usando il file in cache: controlla che la risorsa punti al file nuovo e ricarica.")}</div>`)}
    </div>${datalist}`;
    this.shadowRoot.querySelectorAll('ha-entity-picker').forEach((p) => {
      const path = p.dataset.p; p.hass = h; p.label = p.dataset.label; p.value = this._get(path) || ''; p.allowCustomEntity = true;
      const doms = p.dataset.dom.split(','); p.includeDomains = doms; p.setAttribute('include-domains', JSON.stringify(doms));
      p.addEventListener('value-changed', (ev) => { ev.stopPropagation(); const v = ((ev.detail && ev.detail.value) || '').trim(); if ((this._get(path) || '') === v) return; this._setPath(path, v); this._emit(); });
    });
  }
}

customElements.define('fv-hud-card', FvHudCard);
customElements.define('fv-hud-card-editor', FvHudCardEditor);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'fv-hud-card',
  name: 'FV HUD Card',
  documentationURL: 'https://github.com/Memme1989/fv-hud-card',
  description: 'Full-page photovoltaic view for single or multi inverter setups: animated flow, chart popups (power, voltage, current, SOC) for every element, up to 10 loads, up to 18 indicators with colored thresholds and history, password-protected inverter settings, power history. IT / EN / ES / FR / DE, everything configurable from the editor.',
});
