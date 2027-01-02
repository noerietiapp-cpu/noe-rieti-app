// N.O.E. Rieti 210 — app di produzione (GitHub Pages + Firebase gratuito)
// Nessun polling periodico: i dati si leggono aprendo le sezioni,
// con cache in memoria di 30 minuti per le sezioni stabili.
import { firebaseConfig, configPronta } from './firebase-config.js';

const $ = s => document.querySelector(s);
const appEl = document.getElementById('app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Testo con URL cliccabili: prima escape HTML, poi solo http/https.
function testoConLink(testo) {
  return esc(testo).replace(/https?:\/\/[^\s<]+/g, url => {
    const pulita = url.replace(/[).,;:!?]+$/, '');
    const coda = url.slice(pulita.length);
    return `<a href="${pulita}" target="_blank" rel="noopener">${pulita}</a>${coda}`;
  });
}
// Titolo avviso allerta: colore corrispondente + cerchietto pieno (solo presentazione).
function titoloAvviso(titolo) {
  const m = String(titolo ?? '').toLowerCase().match(/allerta\s+(arancione|gialla|giallo|rossa|rosso|verde)/);
  if (!m) return `<h3>${esc(titolo)}</h3>`;
  const colore = { arancione:'arancione', gialla:'gialla', giallo:'gialla', rossa:'rossa', rosso:'rossa', verde:'verde' }[m[1]];
  return `<h3 class="titolo-allerta allerta-${colore}"><span class="cerchietto-allerta" aria-hidden="true"></span>${esc(titolo)}</h3>`;
}
// Ordinamento avvisi: più nuovo prima, per data/ora di creazione (dati invariati).
function istanteAvviso(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v.toDate === 'function') return v.toDate().getTime() || 0;
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? 0 : t;
}
function ordinaAvvisi(a, b) {
  const chiave = r => istanteAvviso(r.creatoIl) || istanteAvviso(r.dataPubblicazione) || istanteAvviso(r.aggiornatoIl);
  return chiave(b) - chiave(a) || istanteAvviso(b.aggiornatoIl) - istanteAvviso(a.aggiornatoIl);
}
const oggi = () => new Date().toISOString().slice(0, 10);
const DEMO = new URLSearchParams(location.search).has('demo');

const RUOLI = ['PRESIDENTE','VICE PRESIDENTE','SEGRETERIA','TESORIERE','CONSIGLIERE','RESP. MEZZI','RESP. AIB','RESP. APP','VOLONTARIO'];
const RUOLI_OPERATIVI = ['Caposquadra','Autista','Operatore','4° Uomo (Affiancamento)'];
const SEDE_LEGALE_NOE = 'Via Luigi Padronetti s.n.c., 02100 Rieti (RI)';
const CF_NOE = '90041090573';
const TIPI_SERVIZIO = ['Turno in Caserma','Pattugliamento','Pattugliamento AIB','Assistenza alla Popolazione','Supporto alla Popolazione','Manutenzione Mezzi','Manutenzione Sede','Segreteria','Altro'];
const LIMITE_PDF_BYTE = 650 * 1024;      // documento Firestore max 1 MiB, base64 +33%
const LIMITE_FOTO_BYTE = 220 * 1024;     // dopo compressione

let auth, db, fs, fbAuth;
let utente = null;        // {uid,email}
let profilo = null;       // {nome,ruolo,approvato}
let sezione = 'panoramica';
let feedbackMeseInviato = null; // null=da controllare, true/false
let feedbackBloccante = false;
const cache = new Map();  // sezione -> {quando, dati}
const CACHE_MS = 30 * 60 * 1000;
const SEZIONI_CACHE = new Set(['volontari','mezzi','gps','rubrica','documentazione']);

const ruolo = () => (profilo?.ruolo || 'VOLONTARIO').toUpperCase();
const isManager = () => ruolo() !== 'VOLONTARIO';
const isSuper = () => ['RESP. APP','RESP. AIB'].includes(ruolo());
const isCreatore = () => ruolo() === 'RESP. APP';
// Tesserino e statistiche PDF: responsabili tutti, volontario normale solo i propri.
function puoScaricareTesserino(v) {
  if (isManager()) return true;
  const miaEmail = String(utente?.email || '').trim().toLowerCase();
  if (miaEmail && String(v?.email || '').trim().toLowerCase() === miaEmail) return true;
  const mioNome = String(profilo?.nome || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return !!mioNome && String(v?.nome || '').trim().toLowerCase().replace(/\s+/g, ' ') === mioNome;
}
const puoScaricareStatistiche = v => puoScaricareTesserino(v);

// ---------- utilità dati ----------
function parseDettaglio(v) {
  if (Array.isArray(v)) return v;
  try { return JSON.parse(v || '[]'); } catch { return []; }
}
function durataOre(oraInizio, oraFine) {
  const m = s => { const p = String(s || '').match(/^(\d{1,2}):(\d{2})/); return p ? (+p[1]) * 60 + (+p[2]) : null; };
  let a = m(oraInizio), b = m(oraFine);
  if (a === null || b === null) return null;
  if (b < a) b += 24 * 60; // cavallo di mezzanotte
  return (b - a) / 60;
}
function fmtOre(h) {
  if (h === null || h === undefined) return '—';
  const ore = Math.floor(h), min = Math.round((h - ore) * 60);
  return min ? `${ore} h ${String(min).padStart(2,'0')} min` : `${ore} h`;
}
const normNome = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' '); function oreParziali(testo) { const m = String(testo || '').match(/(\d+(?:[.,]\d+)?)\s*(?:h|ore?)\b(?:\s*(\d+)\s*min)?/i); return m ? parseFloat(m[1].replace(',', '.')) + (m[2] ? +m[2] / 60 : 0) : null; } function operatoriDaTesto(testo) { const out = []; const re = /([^,()]+?)\s*\(((?:[^()]|\([^()]*\))*)\)/g; let m; while ((m = re.exec(String(testo || '')))) { const nome = m[1].trim(); if (!nome) continue; const ore = oreParziali(m[2]); out.push({ nome, ruolo: m[2].split(',')[0].trim(), ...(ore !== null ? { oreOperatore: ore } : {}) }); } if (out.length) return out; return String(testo || '').split(',').map(x => x.trim()).filter(Boolean).map(nome => ({ nome })); } function operatoriServizio(s) { const map = new Map(); for (const op of parseDettaglio(s.operatoriDettaglio)) { if (!op?.nome) continue; const ore = Number(op.oreOperatore ?? op.ore); map.set(normNome(op.nome), { ...op, ...(Number.isFinite(ore) && ore > 0 ? { oreOperatore: ore } : {}) }); } for (const op of operatoriDaTesto(s.operatori)) { const k = normNome(op.nome); const prev = map.get(k); map.set(k, prev ? { ...prev, ...op, oreOperatore: op.oreOperatore ?? prev.oreOperatore } : op); } return [...map.values()]; } function orePerVolontario(servizi) {
  const tot = new Map();
  for (const s of servizi) {
    const d = durataOre(s.oraInizio, s.oraFine);
    if (d === null) continue;
    for (const op of operatoriServizio(s)) {
      const k = normNome(op.nome); const cur = tot.get(k) || { nome: op.nome, servizi: 0, ore: 0 };
      cur.servizi++; cur.ore += op.oreOperatore ?? d; tot.set(k, cur);
    }
  }
  return [...tot.values()].sort((a, b) => b.ore - a.ore);
}
function mascheraEmail(e) {
  const [a, b] = String(e || '').split('@');
  return b ? `${(a || '').slice(0, 2)}•••@${b}` : '•••';
}
async function comprimiFoto(file, maxLarghezza, limiteByte = LIMITE_FOTO_BYTE) {
  // 500px profilo / 800px altre, JPEG 0.7, con tetto di peso (secondo passaggio)
  const bmp = await createImageBitmap(file);
  let qualita = 0.7, larghezza = Math.min(bmp.width, maxLarghezza);
  for (let tentativo = 0; tentativo < 4; tentativo++) {
    const canvas = document.createElement('canvas');
    canvas.width = larghezza;
    canvas.height = Math.round(bmp.height * larghezza / bmp.width);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', qualita);
    if (url.length * 0.75 <= limiteByte || tentativo === 3) return url;
    qualita = Math.max(0.45, qualita - 0.12);
    larghezza = Math.round(larghezza * 0.8);
  }
}

// ---------- controllo viso foto volontario (sul dispositivo) ----------
// Solo presenza di un viso, nessun riconoscimento identità/biometria,
// nessuna foto inviata a servizi esterni per l'analisi.
// Prima FaceDetector nativo se disponibile, altrimenti modello Haar
// locale (tracking.js, js/vendor/, caricato solo al bisogno).
let promessaRilevatoreViso = null;
function caricaScriptLocale(src) {
  return new Promise((ok, ko) => {
    const el = document.createElement('script');
    el.src = src; el.onload = ok; el.onerror = ko;
    document.head.appendChild(el);
  });
}
function caricaRilevatoreViso() {
  if (window.tracking?.ViolaJones?.classifiers?.face) return Promise.resolve();
  if (!promessaRilevatoreViso) {
    promessaRilevatoreViso = (async () => {
      await caricaScriptLocale('js/vendor/tracking-min.js?v=1');
      await caricaScriptLocale('js/vendor/face-min.js?v=1');
      if (!window.tracking?.ViolaJones?.classifiers?.face) throw new Error('rilevatore non disponibile');
    })().catch(err => { promessaRilevatoreViso = null; throw err; });
  }
  return Promise.race([promessaRilevatoreViso,
    new Promise((_, ko) => setTimeout(() => ko(new Error('timeout caricamento controllo viso')), 15000))]);
}
async function bitmapDaFoto(sorgente) {
  if (typeof sorgente === 'string') {
    const blob = await (await fetch(sorgente)).blob();
    return createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(blob));
  }
  return createImageBitmap(sorgente, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(sorgente));
}
function frazionePelle(pixels, larghezza, r) {
  let pelle = 0, totale = 0;
  const x1 = Math.min(larghezza, r.x + r.width);
  for (let y = r.y; y < r.y + r.height; y++) {
    for (let x = r.x; x < x1; x++) {
      const i = (y * larghezza + x) * 4, R = pixels[i], G = pixels[i + 1], B = pixels[i + 2];
      const cb = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B;
      const cr = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B;
      if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && R > 60 && R - G >= 8 && G >= B - 15 && G - B <= 80) pelle++;
      totale++;
    }
  }
  return totale ? pelle / totale : 0;
}
function accountSedeH24(nome) {
  return /\bh\s*24\b/i.test(String(nome || ''));
}
async function contieneViso(sorgente) {
  const bmp = await bitmapDaFoto(sorgente);
  try {
    if ('FaceDetector' in window) {
      for (const fastMode of [true, false]) {
        try {
          const volti = await new FaceDetector({ fastMode }).detect(bmp);
          if (volti.length) return true;
        } catch { /* si passa al controllo locale */ }
      }
    }
    await caricaRilevatoreViso();
    // Più dimensioni e correzioni luce/contrasto: foto viso vere ma
    // piccole, scure o compresse non devono essere segnalate.
    for (const lato of [420, 300]) {
      const scala = Math.min(1, lato / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scala));
      const h = Math.max(1, Math.round(bmp.height * scala));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, w, h);
      const originale = ctx.getImageData(0, 0, w, h).data;
      for (const [gamma, contrasto] of [[1, 1], [0.75, 1.15]]) {
        const pixels = new Uint8ClampedArray(originale);
        if (gamma !== 1 || contrasto !== 1) {
          for (let i = 0; i < pixels.length; i += 4) {
            for (let k = 0; k < 3; k++) {
              let v = 255 * Math.pow(pixels[i + k] / 255, gamma);
              pixels[i + k] = Math.max(0, Math.min(255, (v - 128) * contrasto + 128));
            }
          }
        }
        for (const [scalaIniziale, fattore] of [[1, 1.1], [1.5, 1.08]]) {
          const trovati = window.tracking.ViolaJones.detect(pixels, w, h,
            scalaIniziale, fattore, 1, 0, window.tracking.ViolaJones.classifiers.face);
          // Il solo Haar scambia loghi/oggetti per visi: si richiede anche
          // tonalità pelle nel rettangolo, soglia più bassa per visi veri
          // con barba/ombra/casco parziale.
          if (trovati.some(r => r.width * r.height >= w * h * 0.004 &&
              frazionePelle(originale, w, r) >= 0.10)) return true;
        }
      }
    }
    return false;
  } finally {
    bmp.close?.();
  }
}
async function fotoVolontarioValidata(file, nome) {
  if (accountSedeH24(nome)) return comprimiFoto(file, 500); // sede H24: non è una persona
  let ok;
  try {
    ok = await contieneViso(file);
  } catch (err) {
    throw new Error('Controllo viso non riuscito: riprova, se persiste usa un\'altra foto con il viso ben visibile.');
  }
  if (!ok) throw new Error('Serve una foto con il viso visibile: scegli una foto frontale, a colori, con il viso scoperto e abbastanza grande.');
  return comprimiFoto(file, 500);
}
const esitoVisoFotoEsistenti = new Map();
function leggiFileBase64(file) {
  return new Promise((ok, ko) => {
    const r = new FileReader();
    r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(file);
  });
}
function scaricaBlob(blob, nome) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nome; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function scaricaBase64(dataUrl, nome) {
  const [testa, corpo] = dataUrl.split(',');
  const tipo = (testa.match(/:(.*?);/) || [])[1] || 'application/octet-stream';
  const bin = atob(corpo), arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  scaricaBlob(new Blob([arr], { type: tipo }), nome);
}

// ---------- livello dati ----------
const COLLEZIONI = { bacheca:'bacheca', volontari:'volontari', turni:'turni',
  disponibilita:'disponibilita', storico:'storico', mezzi:'mezzi',
  rifornimenti:'rifornimenti', gps:'gps', rubrica:'rubrica',
  documentazione:'documentazione', documentiRespApp:'documentiRespApp', report:'archivio', feedback:'feedback' };

async function leggiSezione(nome, forza = false) {
  if (DEMO) return DATI_DEMO[nome] || [];
  const c = cache.get(nome);
  if (!forza && c && SEZIONI_CACHE.has(nome) && Date.now() - c.quando < CACHE_MS) return c.dati;
  const q = fs.query(fs.collection(db, COLLEZIONI[nome]), fs.limit(400));
  const snap = await fs.getDocs(q);
  const dati = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => !r.eliminato);
  cache.set(nome, { quando: Date.now(), dati });
  return dati;
}
async function salvaRecord(nome, dati, id = null) {
  if (DEMO) { avvisoDemo(); return; }
  const payload = { ...dati, aggiornatoIl: new Date().toISOString(), aggiornatoDa: profilo?.nome || '' };
  if (id) await fs.updateDoc(fs.doc(db, COLLEZIONI[nome], id), payload);
  else await fs.addDoc(fs.collection(db, COLLEZIONI[nome]), { ...payload, creatoIl: payload.aggiornatoIl });
  cache.delete(nome);
}
async function eliminaRecord(nome, id) {
  if (DEMO) { avvisoDemo(); return; }
  await fs.updateDoc(fs.doc(db, COLLEZIONI[nome], id),
    { eliminato: true, eliminatoIl: new Date().toISOString(), eliminatoDa: profilo?.nome || '' });
  cache.delete(nome);
}
function avvisoDemo() { alert('Anteprima dimostrativa: nessuna modifica viene salvata.'); }

// Dati di esempio NON personali, solo per ?demo=1 (verifica locale senza backend)
const DATI_DEMO = {
  bacheca: [{ id:'d1', titolo:'Avviso di esempio', testo:'Testo dimostrativo.', autore:'Segreteria', dataPubblicazione:oggi(), categoria:'Generale' }],
  volontari: [{ id:'d1', nome:'Volontario Esempio', ruolo:'VOLONTARIO', email:'esempio@demo.invalid', telefono:'', stato:'Attivo' }],
  turni: [], disponibilita: [],
  storico: [{ id:'d1', data:oggi(), oraInizio:'16:00', oraFine:'18:00', tipo:'Pattugliamento', mezzo:'Mezzo Esempio', kmIniziali:1000, kmFinali:1042, kmPercorsi:42, motivazione:'Pattugliamento dimostrativo', operatori:'Volontario Esempio (Operatore)', operatoriDettaglio:JSON.stringify([{nome:'Volontario Esempio',ruoloOperativo:'Operatore'}]) }],
  mezzi: [{ id:'d1', nome:'Mezzo Esempio', targa:'XX000XX', km:1042, stato:'Operativo' }],
  rifornimenti: [], gps: [{ id:'d1', nome:'Punto acqua esempio', tipologia:'Idrante', latitudine:42.4, longitudine:12.86 }],
  rubrica: [{ id:'d1', nome:'Emergenza unica', telefono:'112', ordine:1 }],
  documentazione: [], report: [], feedback: []
};

// Registro aperture app (visibile solo al Creatore App in Dati e backup).
// Una registrazione per sessione: anonima se non loggato, con nome se registrato.
function registraApertura(tipo) {
  if (DEMO || !db) return;
  try {
    const chiave = 'apertura-' + tipo + '-' + (utente?.uid || 'anonimo');
    if (sessionStorage.getItem(chiave)) return;
    sessionStorage.setItem(chiave, '1');
  } catch {}
  fs.addDoc(fs.collection(db, 'accessiApp'), {
    quando: new Date().toISOString(),
    tipo,
    nome: tipo === 'anonimo' ? '' : (profilo?.nome || ''),
    email: tipo === 'anonimo' ? '' : (utente?.email || ''),
    ruolo: tipo === 'registrato' ? (profilo?.ruolo || '') : '',
    uid: tipo === 'anonimo' ? '' : (utente?.uid || ''),
    dispositivo: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'cellulare' : 'computer'
  }).catch(() => {});
}
// ---------- avvio ----------
async function avvia() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations()
      .then(rs => Promise.all(rs.map(r => r.unregister()))).catch(() => {});
    if ('caches' in window) caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).catch(() => {});
  }
  if (DEMO) {
    utente = { uid: 'demo', email: 'demo@demo.invalid' };
    profilo = { nome: 'Creatore App (demo)', ruolo: 'RESP. APP', approvato: true };
    mostraApp();
    gestisciDownloadStatisticheQr();
    return;
  }
  if (!configPronta) return mostraConfigMancante();
  let appMod;
  try {
    [appMod, fbAuth, fs] = await Promise.race([
      Promise.all([
        import('https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js'),
        import('https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js')
      ]),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout-avvio')), 15000))
    ]);
  } catch (e) {
    appEl.innerHTML = intestazioneLogin() + `<div class="avviso">
      <strong>Connessione lenta o assente.</strong><br>
      Non riesco a raggiungere il servizio di accesso. Controlla la connessione e riprova.</div>
      <p><button class="btn" onclick="location.reload()">Riprova</button></p></div>`;
    return;
  }
  const app = appMod.initializeApp(firebaseConfig);
  auth = fbAuth.getAuth(app);
  db = fs.getFirestore(app);
  fbAuth.onAuthStateChanged(auth, async user => {
    if (!user) { utente = null; profilo = null; registraApertura('anonimo'); return mostraLogin(); }
    utente = { uid: user.uid, email: user.email };
    try {
      const snap = await Promise.race([fs.getDoc(fs.doc(db, 'users', user.uid)), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout-profilo')), 15000))]);
      profilo = snap.exists() ? snap.data() : null;
    } catch (e) {
      appEl.innerHTML = intestazioneLogin() + `<div class="avviso">
        <strong>Connessione lenta o assente.</strong><br>
        Accesso riuscito, ma non riesco a leggere il tuo profilo. Riprova tra poco.</div>
        <p><button class="btn" onclick="location.reload()">Riprova</button></p></div>`;
      return;
    }
    if (!profilo?.approvato) { registraApertura('in-attesa'); return mostraInAttesa(); } sincronizzaLoginCodici();
    try {
      const volSnap = await Promise.race([
        fs.getDocs(fs.query(fs.collection(db, 'volontari'), fs.where('email', '==', user.email), fs.limit(1))),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout-foto')), 8000))
      ]);
      if (!volSnap.empty) profilo.foto = volSnap.docs[0].data().foto || profilo.foto;
    } catch {}
    await Promise.race([controllaFeedback(), new Promise(resolve => setTimeout(resolve, 8000))]).catch(() => {});
    if (feedbackBloccante) sezione = 'feedback';
    registraApertura('registrato');
    mostraApp();
    gestisciDownloadStatisticheQr();
  });
}
function intestazioneLogin() {
  return `<div class="login-wrap">
    <img class="logo-grande" src="assets/logo-noe.png" alt="Logo N.O.E. Rieti">
    <div class="loghi-istituzionali">
      <img src="assets/logo-pc-lazio.png" alt="Protezione Civile Regione Lazio">
      <img src="assets/logo-regione-lazio.png" alt="Regione Lazio">
    </div>
    <h1>N.O.E. RIETI 210</h1>
    <p class="muted">Nucleo Operativo Emergenza — Protezione Civile</p>`;
}
function mostraConfigMancante() {
  appEl.innerHTML = intestazioneLogin() + `
    <div class="avviso"><strong>Configurazione da completare.</strong><br>
    Inserisci la configurazione del nuovo progetto Firebase gratuito in
    <code>js/firebase-config.js</code>, come spiegato nel README.</div>
    <p><a href="?demo=1">Apri l'anteprima dimostrativa</a> (dati di esempio, nessuna modifica salvata)</p></div>`;
}
function mostraInAttesa() {
  appEl.innerHTML = intestazioneLogin() + `
    <div class="avviso">Registrazione ricevuta. L'accesso sarà attivo dopo
    l'approvazione del Creatore App o di un responsabile.</div>
    <p><button class="btn secondario" id="esci">Esci</button></p></div>`;
  $('#esci').onclick = () => fbAuth.signOut(auth);
}
let sincronizzazioneLoginCodiciInCorso = false; async function sincronizzaLoginCodici() { if (sincronizzazioneLoginCodiciInCorso || !utente || !profilo?.approvato || !isManager()) return; sincronizzazioneLoginCodiciInCorso = true; try { const snap = await fs.getDocs(fs.collection(db, 'volontari')); const validi = new Map(); const daRimuovere = new Set(); snap.forEach(d => { const v = { ...d.data(), id: d.id }; const email = String(v.email || '').trim().toLowerCase(); const codice = codiceTesserino(v); if (v.eliminato || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) daRimuovere.add(codice); else validi.set(codice, email); }); let batch = fs.writeBatch(db); let operazioni = 0; const inviaBatch = async () => { if (!operazioni) return; await batch.commit(); batch = fs.writeBatch(db); operazioni = 0; }; for (const [codice, email] of validi) { batch.set(fs.doc(db, 'loginCodici', codice), { email, aggiornatoIl: fs.serverTimestamp() }); if (++operazioni >= 400) await inviaBatch(); } for (const codice of daRimuovere) { if (validi.has(codice)) continue; batch.delete(fs.doc(db, 'loginCodici', codice)); if (++operazioni >= 400) await inviaBatch(); } await inviaBatch(); } catch (e) { console.warn('Sincronizzazione loginCodici non riuscita', e?.code || ''); } finally { sincronizzazioneLoginCodiciInCorso = false; } } function mostraLogin(messaggio = '') {
  const daQr = new URLSearchParams(location.search).has('statistiche'); let modoLogin = new URLSearchParams(location.search).get('login') === 'codice' ? 'codice' : 'email';
  appEl.innerHTML = intestazioneLogin() + `
    ${daQr ? `<div class="avviso">Accedi con il tuo account N.O.E. per scaricare le statistiche del volontario.</div>` : ''}
    ${messaggio ? `<div class="ok">${esc(messaggio)}</div>` : ''}
    <form id="form-login"><div style="display:flex;gap:8px;margin-bottom:12px"><button class="btn" style="flex:1" type="button" id="modo-email">Email</button><button class="btn secondario" style="flex:1" type="button" id="modo-codice">Codice tesserino</button></div><label id="campo-codice" style="display:none">Codice tesserino <input type="text" name="codice" inputmode="numeric" autocomplete="off" placeholder="13 cifre, inizia con 210"></label>
      <label>Email <input type="email" name="email" required autocomplete="username"></label>
      <label>Password <input type="password" name="password" required autocomplete="current-password"></label>
      <div class="errore" id="errore" hidden></div>
      <button class="btn" type="submit">Entra</button>
      <button class="btn secondario" type="button" id="vai-registrazione">Registrati</button>
      <button class="btn secondario" type="button" id="password-dimenticata">Password dimenticata</button>
    </form></div>`;
  const impostaModoLogin = modo => { modoLogin = modo; const inputEmail = $('#form-login input[name="email"]'); const inputCodice = $('#form-login input[name="codice"]'); inputEmail.closest('label').style.display = modo === 'email' ? '' : 'none'; inputCodice.closest('label').style.display = modo === 'codice' ? '' : 'none'; inputEmail.required = modo === 'email'; inputCodice.required = modo === 'codice'; $('#modo-email').classList.toggle('secondario', modo !== 'email'); $('#modo-codice').classList.toggle('secondario', modo !== 'codice'); $('#modo-email').setAttribute('aria-pressed', String(modo === 'email')); $('#modo-codice').setAttribute('aria-pressed', String(modo === 'codice')); $('#password-dimenticata').style.display = modo === 'email' ? '' : 'none'; $('#errore').hidden = true; }; $('#modo-email').onclick = () => impostaModoLogin('email'); $('#modo-codice').onclick = () => impostaModoLogin('codice'); impostaModoLogin(modoLogin); $('#form-login').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    let email = String(f.get('email') || '').trim().toLowerCase(); const codice = normalizzaCodiceTesserino(f.get('codice') || '');
    const password = String(f.get('password') || '');
    const pulsante = e.target.querySelector('button[type="submit"]');
    const el = $('#errore');
    el.hidden = true;
    pulsante.disabled = true;
    pulsante.textContent = 'Accesso in corso…';
    try {
      await Promise.race([
        (async () => { if (modoLogin === 'codice') { if (!/^210\d{10}$/.test(codice)) throw Object.assign(new Error('codice-non-valido'), { code: 'codice-non-valido' }); const snapCodice = await fs.getDoc(fs.doc(db, 'loginCodici', codice)); email = snapCodice.exists() ? String(snapCodice.data().email || '').trim().toLowerCase() : ''; if (!email) throw Object.assign(new Error('codice-non-valido'), { code: 'codice-non-valido' }); } return fbAuth.signInWithEmailAndPassword(auth, email, password); })(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout-accesso')), 20000))
      ]);
    } catch (err) {
      el.hidden = false;
      el.textContent = err?.message === 'timeout-accesso'
        ? 'Accesso troppo lento: controlla la connessione e riprova.'
        : err?.code === 'auth/too-many-requests'
          ? 'Troppi tentativi: aspetta qualche minuto e riprova.'
          : err?.code === 'auth/network-request-failed' || err?.code === 'unavailable'
            ? 'Connessione assente o instabile: riprova tra poco.'
            : modoLogin === 'codice' ? 'Codice o password non corretti' : 'Email o password non corretti.';
      pulsante.disabled = false;
      pulsante.textContent = 'Entra';
    }
  };
  $('#vai-registrazione').onclick = mostraRegistrazione;
  $('#password-dimenticata').onclick = async () => {
    const email = document.querySelector('[name=email]').value.trim();
    if (!email) return alert('Scrivi prima la tua email.');
    await fbAuth.sendPasswordResetEmail(auth, email);
    alert('Se l\'email è registrata, riceverai il link per reimpostare la password.');
  };
}
function mostraRegistrazione() {
  appEl.innerHTML = intestazioneLogin() + `
    <h2>Registrazione volontario</h2>
    <form id="form-reg">
      <label>Nome e cognome <input name="nome" required></label>
      <label>Email <input type="email" name="email" required autocomplete="username"></label>
      <label>Telefono <input name="telefono" inputmode="tel"></label>
      <label>Codice fiscale <input name="codiceFiscale" maxlength="16" style="text-transform:uppercase"></label>
      <label>Foto con il viso visibile (obbligatoria) <input type="file" name="foto" accept="image/*" required></label>
      <label>Password <input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
      <div class="errore" id="errore" hidden></div>
      <button class="btn" type="submit">Invia registrazione</button>
      <button class="btn secondario" type="button" id="torna-login">Torna all'accesso</button>
    </form>
    <p class="muted">La registrazione resta in attesa di approvazione del Creatore App o di un responsabile.</p></div>`;
  $('#torna-login').onclick = () => mostraLogin();
  $('#form-reg').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const fotoFile = f.get('foto');
    if (!fotoFile || !fotoFile.size) return alert('La foto è obbligatoria.');
    try {
      const foto = await fotoVolontarioValidata(fotoFile, f.get('nome'));
      const cred = await fbAuth.createUserWithEmailAndPassword(auth, f.get('email'), f.get('password'));
      await fs.setDoc(fs.doc(db, 'registrazioniInAttesa', cred.user.uid), {
        nome: f.get('nome'), email: f.get('email'), telefono: f.get('telefono'),
        codiceFiscale: String(f.get('codiceFiscale') || '').toUpperCase(), foto,
        stato: 'in attesa', creatoIl: new Date().toISOString()
      });
      await fbAuth.signOut(auth);
      mostraLogin('Registrazione inviata: in attesa di approvazione.');
    } catch (err) {
      const el = $('#errore'); el.hidden = false;
      el.textContent = err.message && /viso/i.test(err.message) ? err.message
        : 'Registrazione non riuscita: ' + (err.code === 'auth/email-already-in-use' ? 'email già registrata.' : 'controlla i dati e riprova.');
    }
  };
}

// ---------- guscio e navigazione ----------
const VOCI = [
  ['panoramica','Inizio','⌂'], ['turni','Turni','◷'], ['bacheca','Bacheca','▤'],
  ['volontari','Volontari','⚑'], ['altro','Altro','☰']
];
const VOCI_ALTRO = [
  ['storico','Storico servizi'], ['disponibilita','Disponibilità'], ['mezzi','Mezzi'],
  ['rifornimenti','Rifornimenti'], ['gps','Punti GPS / acqua'], ['rubrica','Rubrica Emergenza'],
  ['documentazione','Documentazione'], ['report','Report'], ['feedback','Feedback'],
  ['gestione-accessi','Gestione accessi'], ['dati','Dati e backup']
];
function mostraApp() {
  appEl.innerHTML = `
  <header class="testata">
    <div class="testata-titolo"><h1>N.O.E. RIETI 210</h1><div class="sotto">Protezione Civile — Codice 210</div></div>
    <div class="testata-logo-foto">
      <span></span>
      <img class="logo" src="assets/logo-noe.png" alt="Logo N.O.E. Rieti">
      ${profilo?.foto ? `<img class="foto-utente" src="${profilo.foto}" alt="Foto di ${esc(profilo.nome || 'volontario')}">` : '<span></span>'}
    </div>
    <div class="utente-chip">${esc(profilo?.nome || '')} · <span class="muted">${esc(ruolo())}</span></div>
    <button class="btn piccolo" id="esci">Esci</button>
    <div class="sede-legale testata-sede">Sede legale: ${SEDE_LEGALE_NOE} · C.F. ${CF_NOE}</div>
  </header>
  <main class="contenitore">
    <nav class="nav-laterale" id="nav-desktop"></nav>
    <div id="contenuto"><p class="caricamento">Caricamento…</p></div>
    <footer class="piede">
      <img src="assets/logo-noe.png" alt="N.O.E. Rieti">
      <img src="assets/logo-pc-lazio.png" alt="Protezione Civile Regione Lazio">
      <img src="assets/logo-regione-lazio.png" alt="Regione Lazio">
      <div>Nucleo Operativo Emergenza Rieti — Protezione Civile Regione Lazio<br>Sede legale: ${SEDE_LEGALE_NOE} · C.F. ${CF_NOE}</div>
    </footer>
  </main>
  <nav class="nav-bassa" id="nav-mobile"></nav>`;
  $('#esci').onclick = () => DEMO ? location.reload() : fbAuth.signOut(auth);
  const vociDesktop = [...VOCI.slice(0, 4), ...VOCI_ALTRO];
  $('#nav-desktop').innerHTML = vociDesktop.map(([id, nome]) =>
    `<button data-sezione="${id}">${nome}</button>`).join('');
  $('#nav-mobile').innerHTML = VOCI.map(([id, nome, icona]) =>
    `<button data-sezione="${id}"><span class="icona">${icona}</span>${nome}</button>`).join('');
  document.querySelectorAll('[data-sezione]').forEach(b =>
    b.onclick = () => vai(b.dataset.sezione));
  vai(sezione);
}
function vai(nome) {
  if (feedbackBloccante && nome !== 'feedback') nome = 'feedback';
  sezione = nome;
  document.querySelectorAll('[data-sezione]').forEach(b =>
    b.classList.toggle('attivo', b.dataset.sezione === nome ||
      (nome !== 'altro' && b.dataset.sezione === 'altro' && VOCI_ALTRO.some(v => v[0] === nome))));
  const c = $('#contenuto');
  c.innerHTML = '<p class="caricamento">Caricamento…</p>';
  window.scrollTo(0, 0);
  const viste = { panoramica: vistaPanoramica, altro: vistaAltro, turni: vistaTurni,
    report: vistaReport, 'gestione-accessi': vistaGestioneAccessi, dati: vistaDati,
    rubrica: vistaRubrica, documentazione: vistaDocumentazione, volontari: vistaVolontari, feedback: vistaFeedback };
  (viste[nome] || (() => vistaGenerica(nome)))().catch(err => {
    c.innerHTML = `<div class="errore">Errore di caricamento: ${esc(err.message || err)}</div>`;
  });
}
function vistaAltro() {
  $('#contenuto').innerHTML = `<h2>Altro</h2><div class="griglia due">` +
    VOCI_ALTRO.filter(([id]) => (id !== 'gestione-accessi' || isCreatore()) && (id !== 'report' || isManager()))
      .map(([id, nome]) => `<button class="btn secondario" data-vai="${id}" style="min-height:60px">${nome}</button>`).join('') +
    `</div>`;
  document.querySelectorAll('[data-vai]').forEach(b => b.onclick = () => vai(b.dataset.vai));
  return Promise.resolve();
}
function compleannoOggi(volontario) {
  const cf = String(volontario.codiceFiscale || '').toUpperCase();
  if (cf.length !== 16) return false;
  const mesi = { A:1, B:2, C:3, D:4, E:5, H:6, L:7, M:8, P:9, R:10, S:11, T:12 };
  const mese = mesi[cf[8]];
  let giorno = Number(cf.slice(9, 11));
  if (giorno > 40) giorno -= 40;
  const ora = new Date();
  return mese === ora.getMonth() + 1 && giorno === ora.getDate();
}
async function vistaPanoramica() {
  const [turni, storico, mezzi, bacheca, volontari] = await Promise.all(
    ['turni','storico','mezzi','bacheca','volontari'].map(s => leggiSezione(s)));
  const compleanni = volontari.filter(v => v.email !== 'noerietiapp@gmail.com' && compleannoOggi(v));
  let registrazioniInAttesa = 0;
  if (isCreatore() && !DEMO) {
    try {
      const snap = await fs.getDocs(fs.collection(db, 'registrazioniInAttesa'));
      registrazioniInAttesa = snap.docs.filter(d => d.data().stato === 'in attesa').length;
    } catch (e) { registrazioniInAttesa = 0; }
  }
  const mese = oggi().slice(0, 7);
  const serviziMese = storico.filter(s => String(s.data).startsWith(mese));
  const oreMese = orePerVolontario(serviziMese).reduce((t, v) => t + v.ore, 0);
  const scadenze = mezzi.flatMap(m => ['scadenzaAssicurazione','scadenzaRevisione','scadenzaTagliando','scadenzaBollo']
    .filter(k => m[k]).map(k => ({ mezzo: m.nome, tipo: k.replace('scadenza',''), data: m[k] })))
    .filter(s => s.data <= new Date(Date.now() + 45 * 864e5).toISOString().slice(0,10))
    .sort((a, b) => a.data.localeCompare(b.data));
  $('#contenuto').innerHTML = `
    <section class="carta hero">
      <img class="logo-grande" src="assets/logo-noe.png" alt="Logo N.O.E. Rieti">
      <div class="loghi-istituzionali">
        <img src="assets/logo-pc-lazio.png" alt="Protezione Civile Regione Lazio">
        <img src="assets/logo-regione-lazio.png" alt="Regione Lazio">
      </div>
      <h2>NUCLEO OPERATIVO EMERGENZA RIETI</h2>
      <div>PROTEZIONE CIVILE — CODICE 210</div>
      <div class="sede-legale">Sede legale: ${SEDE_LEGALE_NOE} · C.F. ${CF_NOE}</div>
      <div><strong>Reperibilità H24: <a href="tel:+393793954151">379 395 4151</a></strong> · Emergenze 112</div>
    </section>
    ${compleanni.length ? `<div class="carta compleanno"><span class="torta">🎂</span><div><strong>Auguri ${compleanni.map(v => esc(v.nome)).join(', ')}!</strong><br>Buon compleanno da tutto il N.O.E. Rieti 210.</div></div>` : ''}
    ${registrazioniInAttesa ? `<div class="carta"><strong>${registrazioniInAttesa} registrazione/i in attesa di approvazione.</strong>
       Controlli foto e dati, scelga il ruolo e approvi o rifiuti.
       <div class="azioni"><button class="btn" data-vai="gestione-accessi">Vai a Gestione accessi</button></div></div>` : ''}
    ${(!feedbackMeseInviato && new Date().getDate() >= 15 && new Date().getDate() <= 20)
      ? `<div class="carta"><strong>Feedback mensile da inviare entro il 20.</strong>
         Dal 21 l'app resta bloccata finche' non lo compila.
         <div class="azioni"><button class="btn" data-vai="feedback">Compila feedback</button></div></div>` : ''}
    <div class="accessi-rapidi">
      <button class="btn" data-vai="turni">Apri / chiudi servizio</button>
      <button class="btn pericolo" data-vai="rubrica">Rubrica Emergenza</button>
      <button class="btn secondario" data-vai="documentazione">Documentazione</button>
      ${isCreatore() ? '<button class="btn secondario" data-vai="report">Report mensile</button>' : '<button class="btn secondario" data-vai="bacheca">Bacheca</button>'}
    </div>
    <div class="griglia tre">
      <div class="carta"><div class="numero">${turni.length}</div>Servizi aperti</div>
      <div class="carta"><div class="numero">${serviziMese.length}</div>Servizi questo mese</div>
      <div class="carta"><div class="numero">${fmtOre(oreMese)}</div>Ore volontari questo mese</div>
    </div>
    ${turni.length ? `<h3>Servizi aperti</h3>` + turni.map(t => schedaTurno(t)).join('') : ''}
    ${isManager() && scadenze.length ? `<h3>Scadenze mezzi vicine</h3><div class="carta">` +
      scadenze.map(s => `<p class="attenzione">⚠ <strong>${esc(s.mezzo)}</strong> — ${esc(s.tipo)}: ${esc(s.data)}</p>`).join('') + `</div>` : ''}
    <h3>Ultimi avvisi</h3>
    ${[...bacheca].sort(ordinaAvvisi).slice(0, 3).map(a => `<div class="scheda">${titoloAvviso(a.titolo)}${a.foto?`<img class="foto foto-bacheca" src="${a.foto}" alt="Foto avviso" data-ingrandisci-foto title="Tocca per ingrandire">`:''}<p>${testoConLink(a.testo)}</p>
      <p class="muted">${esc(a.autore || '')} · ${esc(a.dataPubblicazione || '')}</p></div>`).join('') || '<p class="muted">Nessun avviso.</p>'}`;
  document.querySelectorAll('[data-vai]').forEach(b => b.onclick = () => vai(b.dataset.vai));
}

// ---------- feedback mensile obbligatorio ----------
function periodoFeedback() { return oggi().slice(0, 7); }
function idFeedbackMese() { return `${utente.uid}_${periodoFeedback()}`; }
async function controllaFeedback() {
  if (DEMO || !utente) { feedbackMeseInviato = true; feedbackBloccante = false; return; }
  try {
    const snap = await fs.getDoc(fs.doc(db, 'feedback', idFeedbackMese()));
    feedbackMeseInviato = snap.exists();
  } catch { feedbackMeseInviato = false; }
  feedbackBloccante = !feedbackMeseInviato && new Date().getDate() > 20 && !isCreatore();
}
async function vistaFeedback() {
  if (feedbackMeseInviato === null) await Promise.race([controllaFeedback(), new Promise(resolve => setTimeout(resolve, 8000))]).catch(() => {});
  const periodo = periodoFeedback();
  let elenco = '';
  if (isCreatore()) {
    const tutti = await leggiSezione('feedback', true);
    elenco = '<h3>Feedback ricevuti</h3>' + (tutti.length ? tutti.map(r => `
      <article class="scheda"><h3>${esc(r.periodo || '')} · voto ${esc(r.voto || '—')}</h3>
      <p>${esc(r.cosaPiace || '')}</p><p class="muted">${esc(r.migliorie || '')}</p>
      <p class="muted">${esc(r.autore || '')} · ${esc(r.dataInvio || '')}</p></article>`).join('')
      : '<p class="muted">Nessun feedback.</p>');
  }
  $('#contenuto').innerHTML = `
    <h2>Feedback mensile obbligatorio</h2>
    ${feedbackBloccante ? `<div class="carta"><strong>Accesso bloccato:</strong>
      manca il feedback di ${esc(periodo)}. Compili il modulo qui sotto per
      sbloccare l'app. In emergenza operativa usi radio e telefono come sempre.</div>` : ''}
    ${feedbackMeseInviato && !isCreatore()
      ? `<div class="carta">Feedback di ${esc(periodo)} gia' inviato. Grazie.
         Puo' aggiornarlo reinviando il modulo.</div>` : ''}
    <form id="form-feedback" class="carta">
      <label>Periodo <input name="periodo" value="${esc(periodo)}" readonly></label>
      <label>Voto da 1 a 5 <input name="voto" type="number" min="1" max="5" step="1" required></label>
      <label>Cosa piace <textarea name="cosaPiace" rows="3"></textarea></label>
      <label>Migliorie proposte <textarea name="migliorie" rows="3"></textarea></label>
      <p class="muted">Il feedback e' visibile solo al Responsabile App, non e' anonimo.</p>
      <button class="btn" type="submit">Invia feedback</button>
    </form>${elenco}`;
  $('#form-feedback').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = 'Invio in corso…';
    const f = new FormData(e.target);
    const dati = { periodo, voto: Number(f.get('voto')), cosaPiace: f.get('cosaPiace'),
      migliorie: f.get('migliorie'), autore: profilo.nome, email: utente.email,
      dataInvio: oggi(), eliminato: false,
      aggiornatoIl: new Date().toISOString(), aggiornatoDa: profilo.nome };
    if (DEMO) { avvisoDemo(); return; }
    await fs.setDoc(fs.doc(db, 'feedback', idFeedbackMese()), dati, { merge: true });
    feedbackMeseInviato = true; feedbackBloccante = false;
    vai('panoramica');
    gestisciDownloadStatisticheQr();
  };
}

function badgeStatoMezzo(stato) {
  const cfg = {
    'In servizio': ['operativo', 'M7 14c1.5 2 8.5 2 10 0'],
    'Operativo': ['operativo', 'M7 14c1.5 2 8.5 2 10 0'],
    'In manutenzione': ['manutenzione', 'M7 15h10'],
    'Fuori servizio': ['fuori-servizio', 'M7 16c1.5-2 8.5-2 10 0']
  }[stato] || ['', 'M7 15h10'];
  return `<span class="badge stato-mezzo ${cfg[0]}"><svg class="faccina" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="8.5" cy="9.5" r="1.3" fill="currentColor"/><circle cx="15.5" cy="9.5" r="1.3" fill="currentColor"/><path d="${cfg[1]}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>${esc(stato || '')}</span>`;
}
// ---------- sezioni generiche ----------
const QR_LIBRETTO=[['l200','assets/qr/qr-l200.png'],['steed','assets/qr/qr-steed.png'],['mahindra','assets/qr/qr-mahindra.png'],['bolero','assets/qr/qr-mahindra.png']]; function qrLibrettoHtml(r){const nome=String(r.nome||'').toLowerCase().replace(/[^a-z0-9]/g,'');const q=QR_LIBRETTO.find(x=>nome.includes(x[0]));if(!q)return '';return '<div class="qr-libretto"><span>QR libretto</span><button type="button" class="qr-libretto-btn" data-qr-libretto="'+q[1]+'" aria-label="Ingrandisci QR libretto"><img src="'+q[1]+'" alt="QR libretto"></button><small>Tocca per ingrandire</small></div>';} function apriQrLibretto(src){const o=document.createElement('div');o.className='qr-libretto-full';o.setAttribute('role','button');o.setAttribute('aria-label','Chiudi QR libretto');o.innerHTML='<img src="'+src+'" alt="QR libretto"><span>QR libretto — tocca per chiudere</span>';o.onclick=()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});o.remove();};document.body.appendChild(o);if(o.requestFullscreen)o.requestFullscreen().catch(()=>{});} const CONFIG = {
  bacheca: { titolo:'Bacheca', crea:() => isManager(), elimina:() => isSuper(),
    campi:[['titolo','Titolo','text',1],['categoria','Categoria','text'],['testo','Testo','textarea',1],['foto','Foto (facoltativa)','foto'],['scadenza','Scadenza','date']],
    scheda:r => `${titoloAvviso(r.titolo)}${r.foto?`<img class="foto foto-bacheca" src="${r.foto}" alt="Foto avviso ${esc(r.titolo||'')}" data-ingrandisci-foto title="Tocca per ingrandire">`:''}<p>${testoConLink(r.testo)}</p><p class="muted">${esc(r.autore||'')} · ${esc(r.dataPubblicazione||'')} ${r.categoria?'· '+esc(r.categoria):''}</p>`,
    nuovi:() => ({ autore: profilo.nome, ruoloAutore: ruolo(), dataPubblicazione: oggi(), lettiDa: [] }),
    ordina: ordinaAvvisi },
  disponibilita: { titolo:'Disponibilità', crea:() => true, elimina:() => true,
    campi:[['data','Data','date',1],['oraInizio','Dalle','time'],['oraFine','Alle','time'],['note','Note','textarea']],
    scheda:r => `<h3>${esc(r.volontario||r.email||'')}</h3><p>${esc(r.data)} ${esc(r.oraInizio||'')}–${esc(r.oraFine||'')}</p><p class="muted">${esc(r.note||'')}</p>`,
    nuovi:() => ({ volontario: profilo.nome, email: utente.email }) },
  storico: { titolo:'Storico servizi', crea:() => isManager(), elimina:() => isManager(),
    campi:[['data','Data','date',1],['oraInizio','Ora inizio','time'],['oraFine','Ora fine','time'],
      ['tipo','Tipo','select',0,TIPI_SERVIZIO],['mezzo','Mezzo','text'],['kmIniziali','Km iniziali','number'],
      ['kmFinali','Km finali','number'],['operatori','Operatori','textarea'],['motivazione','Motivazione','textarea'],['noteChiusura','Note fine servizio','textarea']],
    scheda:r => `<h3>${esc(r.data)} · ${esc(r.tipo||'Servizio')}</h3>
      <p>${esc(r.oraInizio||'')}–${esc(r.oraFine||'')} (${fmtOre(durataOre(r.oraInizio,r.oraFine))}) · ${esc(r.mezzo||'Senza mezzo')}
      ${r.kmIniziali!==''&&r.kmIniziali!=null?`· km ${esc(r.kmIniziali)} → ${esc(r.kmFinali)}${r.kmPercorsi!==''&&r.kmPercorsi!=null?` (${esc(r.kmPercorsi)} km percorsi)`:''}`:(r.kmPercorsi!==''&&r.kmPercorsi!=null?`· ${esc(r.kmPercorsi)} km percorsi`:'')}</p>
      <p>${esc(r.operatori||'')}</p><p class="muted">${esc(r.motivazione||'')}</p>
      ${r.noteChiusura?`<p class="muted">${esc(r.noteChiusura)}</p>`:''}`,
    ordina:(a,b) => String(b.data).localeCompare(String(a.data)) },
  mezzi: { titolo:'Mezzi', crea:() => isManager(), elimina:() => isSuper(), modifica:() => isSuper(),
    campi:[['nome','Nome','text',1],['targa','Targa','text'],['km','Km attuali','number'],['carburante','Carburante','text'],
      ['stato','Stato','select',0,['In servizio','In manutenzione','Fuori servizio']],
      ['scadenzaAssicurazione','Scadenza assicurazione','date'],['scadenzaRevisione','Scadenza revisione','date'],
      ['scadenzaTagliando','Scadenza tagliando','date'],['scadenzaBollo','Scadenza bollo','date'],
      ['foto','Foto','foto'],['note','Note','textarea']],
    scheda:r => `<h3>${esc(r.nome)} ${badgeStatoMezzo(r.stato)}</h3>${qrLibrettoHtml(r)}
      <p>${esc(r.targa||'')} · km ${esc(r.km??'—')} · ${esc(r.carburante||'')}</p>
      ${r.foto?`<img class="foto" src="${r.foto}" alt="Foto ${esc(r.nome)}">`:''}
      <p class="muted">${['Assicurazione','Revisione','Tagliando','Bollo'].map(t=>r['scadenza'+t]?`${t}: ${r['scadenza'+t]}`:'').filter(Boolean).join(' · ')}</p>` },
  rifornimenti: { titolo:'Rifornimenti', crea:() => true, elimina:() => isSuper(),
    campi:[['data','Data','date',1],['ora','Ora','time'],['mezzo','Mezzo','text',1],['litri','Litri','number'],
      ['importo','Importo €','number'],['kmMezzo','Km mezzo','number'],['carburante','Carburante','text'],
      ['fotoScontrino','Foto scontrino','foto'],['note','Note','textarea']],
    scheda:r => `<h3>${esc(r.data)} ${esc(r.ora||'')} · ${esc(r.mezzo)}</h3>
      <p>${esc(r.litri||'—')} litri · € ${esc(r.importo||'—')}${r.litri&&r.importo?` · € ${(r.importo/r.litri).toFixed(3)}/litro`:''} · km ${esc(r.kmMezzo||'non registrato')}</p>
      <p class="muted">${esc(r.operatore||'')}</p>
      ${r.fotoScontrino?`<img class="foto" src="${r.fotoScontrino}" alt="Scontrino">`:''}`,
    nuovi:() => ({ operatore: profilo.nome }),
    ordina:(a,b) => String(b.data).localeCompare(String(a.data)) },
  gps: { titolo:'Punti GPS / acqua', crea:() => isManager(), elimina:() => isManager(),
    campi:[['nome','Nome','text',1],['tipologia','Tipologia','select',0,['Idrante','Punto acqua','Sede','Altro']],
      ['latitudine','Latitudine','number'],['longitudine','Longitudine','number'],['foto','Foto','foto'],['note','Note','textarea']],
    scheda:r => `<h3>${esc(r.nome)} <span class="badge">${esc(r.tipologia||'')}</span></h3>
      <p class="muted">${esc(r.latitudine)}, ${esc(r.longitudine)}${r.latitudineOriginale?` (valore originale: ${esc(r.latitudineOriginale)})`:''}</p>
      ${r.foto?`<img class="foto" src="${r.foto}" alt="Foto punto">`:''}
      <p>${esc(r.note||'')}</p>
      <div class="azioni"><a class="btn piccolo" target="_blank" rel="noopener"
        href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(r.latitudine+','+r.longitudine)}">Naviga</a></div>` },
  feedback: { titolo:'Feedback', crea:() => true, elimina:() => isCreatore(),
    campi:[['periodo','Periodo MM/AAAA','text',1],['voto','Voto 1–5','number'],['cosaPiace','Cosa piace','textarea'],['migliorie','Migliorie','textarea']],
    scheda:r => isCreatore()
      ? `<h3>${esc(r.periodo)} · voto ${esc(r.voto||'—')}</h3><p>${esc(r.cosaPiace||'')}</p><p class="muted">${esc(r.migliorie||'')}</p><p class="muted">${esc(r.autore||'')}</p>`
      : `<h3>${esc(r.periodo)}</h3><p class="muted">Feedback inviato. La lettura è riservata al Creatore App.</p>`,
    nuovi:() => ({ autore: profilo.nome, email: utente.email, dataInvio: oggi() }) }
};
async function vistaGenerica(nome) {
  const cfg = CONFIG[nome];
  if (!cfg) { $('#contenuto').innerHTML = '<p>Sezione non trovata.</p>'; return; }
  let dati = (nome === 'feedback' && !isCreatore()) ? [] : await leggiSezione(nome);
  if (cfg.ordina) dati = [...dati].sort(cfg.ordina);
  $('#contenuto').innerHTML = `
    <div class="riga"><h2>${cfg.titolo}</h2><div class="spazio"></div>
    ${cfg.crea() ? `<button class="btn" id="nuovo">+ Nuovo</button>` : ''}</div>
    <input class="ricerca" id="cerca" type="search" placeholder="Cerca…">
    <div id="lista"></div>`;
  const disegna = filtro => {
    const visibili = dati.filter(r => JSON.stringify(r).toLowerCase().includes(filtro.toLowerCase()));
    $('#lista').innerHTML = visibili.length ? visibili.map(r => `
      <article class="scheda">${cfg.scheda(r)}
        <div class="azioni">
          ${(cfg.modifica ? cfg.modifica() : cfg.crea()) ? `<button class="btn secondario piccolo" data-modifica="${r.id}">Modifica</button>` : ''}
          ${cfg.elimina() ? `<button class="btn pericolo piccolo" data-elimina="${r.id}">Elimina</button>` : ''}
        </div></article>`).join('')
      : '<p class="muted">Nessun elemento.</p>';
    document.querySelectorAll('[data-modifica]').forEach(b => b.onclick = () =>
      moduloGenerico(nome, cfg, dati.find(r => r.id === b.dataset.modifica)));
    document.querySelectorAll('[data-elimina]').forEach(b => b.onclick = async () => {
      if (!confirm('Eliminare questo elemento? Andrà nel cestino e potrà essere ripristinato.')) return;
      await eliminaRecord(nome, b.dataset.elimina); vai(nome);
    });
    document.querySelectorAll('[data-modifica-volontario]').forEach(b => b.onclick = () => {
      const v = volontari.find(x => x.id === b.dataset.modificaVolontario);
      const suoi = Array.isArray(v.corsi) ? v.corsi : [];
      const modale = apriModale(`Modifica scheda di ${v.nome}`, `
        <form id="form-volontario">
          <label>Nome e cognome <input name="nome" value="${esc(v.nome || '')}" required></label>
          <label>Telefono <input name="telefono" value="${esc(v.telefono || '')}" inputmode="tel"></label>
          <label>Email <input value="${esc(v.email || '')}" readonly></label>
          <label>Codice fiscale <input name="codiceFiscale" value="${esc(v.codiceFiscale || '')}" maxlength="16" style="text-transform:uppercase"></label>
          <label>Gruppo sanguigno <input name="gruppoSanguigno" value="${esc(v.gruppoSanguigno || '')}"></label>
          <label>Foto <input type="file" name="foto" accept="image/*"></label>
          <label>Note <textarea name="note" rows="3">${esc(v.note || '')}</textarea></label>
          <strong>Corsi</strong>
          ${CORSI.map(([nome, icona]) => `<label class="corso-check"><input type="checkbox" name="corso" value="${esc(nome)}" ${suoi.includes(nome) ? 'checked' : ''}> ${icona} ${esc(nome)}</label>`).join('')}
          <button class="btn" type="submit">Salva scheda</button>
        </form>`);
      modale.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const f = new FormData(e.target);
        const { id, ...dati } = v;
        dati.nome = f.get('nome');
        dati.telefono = f.get('telefono');
        dati.codiceFiscale = String(f.get('codiceFiscale') || '').toUpperCase();
        dati.gruppoSanguigno = f.get('gruppoSanguigno');
        dati.note = f.get('note');
        dati.corsi = [...e.target.querySelectorAll('input[name=corso]:checked')].map(x => x.value);
        const foto = f.get('foto');
        try {
          if (foto && foto.size) dati.foto = await fotoVolontarioValidata(foto, dati.nome || v.nome);
        } catch (err) { return alert(err.message); }
        await salvaRecord('volontari', dati, id);
        modale.remove(); vai('volontari');
      };
    });
    document.querySelectorAll('[data-corsi]').forEach(b => b.onclick = () => {
      const v = volontari.find(x => x.id === b.dataset.corsi);
      const suoi = Array.isArray(v.corsi) ? v.corsi : [];
      const modale = apriModale(`Corsi di ${v.nome}`, `
        <form id="form-corsi">
          ${CORSI.map(([nome, icona]) => `<label class="corso-check"><input type="checkbox" name="corso" value="${esc(nome)}" ${suoi.includes(nome) ? 'checked' : ''}> ${icona} ${esc(nome)}</label>`).join('')}
          <button class="btn" type="submit">Salva corsi</button>
        </form>`);
      modale.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const corsi = [...e.target.querySelectorAll('input[name=corso]:checked')].map(x => x.value);
        const { id, ...dati } = v;
        await salvaRecord('volontari', { ...dati, corsi }, id);
        modale.remove(); vai('volontari');
      };
    });
  };
  disegna('');
  $('#cerca').oninput = e => disegna(e.target.value);
  const nuovo = $('#nuovo');
  if (nuovo) nuovo.onclick = () => moduloGenerico(nome, cfg, null);
}
function apriModale(titolo, corpoHtml) {
  const sfondo = document.createElement('div');
  sfondo.className = 'modale-sfondo';
  sfondo.innerHTML = `<div class="modale" role="dialog" aria-label="${esc(titolo)}">
    <div class="riga"><h2>${esc(titolo)}</h2><div class="spazio"></div>
    <button class="btn secondario piccolo" data-chiudi>Chiudi</button></div>${corpoHtml}</div>`;
  document.body.appendChild(sfondo);
  sfondo.querySelector('[data-chiudi]').onclick = () => sfondo.remove();
  sfondo.addEventListener('click', e => { if (e.target === sfondo) sfondo.remove(); });
  return sfondo;
}
document.addEventListener('click', e => {
  const qrBtn = e.target.closest?.('[data-qr-libretto]'); if (qrBtn) { apriQrLibretto(qrBtn.dataset.qrLibretto); return; } const img = e.target.closest?.('[data-ingrandisci-foto]');
  if (!img) return;
  apriModale('Foto avviso', `<img class="foto foto-ingrandita" src="${img.src}" alt="${esc(img.alt || 'Foto avviso')}">`);
});
function campoHtml([nome, etichetta, tipo, obbligatorio, opzioni], valore = '') {
  if (tipo === 'textarea') return `<label>${etichetta}<textarea name="${nome}" ${obbligatorio?'required':''}>${esc(valore)}</textarea></label>`;
  if (tipo === 'select') return `<label>${etichetta}<select name="${nome}">${(opzioni||[]).map(o =>
    `<option ${o===valore?'selected':''}>${esc(o)}</option>`).join('')}</select></label>`;
  if (tipo === 'foto') return `<div class="campo-foto"><label>${etichetta}<input type="file" name="${nome}" accept="image/*" data-foto-input="${nome}"></label>
    <div data-foto-anteprima="${nome}">${valore?`<img class="foto anteprima-foto" src="${valore}" alt="Anteprima foto">`:''}</div>
    <button class="btn secondario piccolo" type="button" data-foto-rimuovi="${nome}" ${valore?'':'hidden'}>Rimuovi foto</button>
    <input type="hidden" name="${nome}Rimossa" value=""></div>`;
  return `<label>${etichetta}<input type="${tipo}" name="${nome}" value="${esc(valore)}"
    ${tipo==='number'?'step="any" inputmode="decimal"':''} ${obbligatorio?'required':''}></label>`;
}
function moduloGenerico(nome, cfg, record) {
  const modale = apriModale((record ? 'Modifica ' : 'Nuovo ') + cfg.titolo, `
    <form id="form-generico">
      ${cfg.campi.map(c => campoHtml(c, record?.[c[0]] ?? (c[2]==='date' ? oggi() : ''))).join('')}
      <button class="btn" type="submit">Salva</button>
    </form>`);
  modale.querySelectorAll('[data-foto-input]').forEach(inp => {
    const nomeCampo = inp.dataset.fotoInput;
    const anteprima = modale.querySelector(`[data-foto-anteprima="${nomeCampo}"]`);
    const rimuovi = modale.querySelector(`[data-foto-rimuovi="${nomeCampo}"]`);
    const rimossa = modale.querySelector(`input[name="${nomeCampo}Rimossa"]`);
    inp.onchange = () => {
      const file = inp.files?.[0];
      if (!file) return;
      rimossa.value = '';
      const url = URL.createObjectURL(file);
      anteprima.innerHTML = `<img class="foto anteprima-foto" src="${url}" alt="Anteprima foto">`;
      rimuovi.hidden = false;
    };
    rimuovi.onclick = () => {
      inp.value = ''; rimossa.value = '1';
      anteprima.innerHTML = ''; rimuovi.hidden = true;
    };
  });
  modale.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const dati = { ...(record || {}), ...(cfg.nuovi ? cfg.nuovi() : {}) };
    delete dati.id;
    for (const [campo, , tipo] of cfg.campi) {
      if (tipo === 'foto') {
        const file = f.get(campo);
        if (f.get(campo + 'Rimossa') === '1') dati[campo] = '';
        else if (file && file.size) dati[campo] = nome === 'bacheca'
          ? await comprimiFoto(file, 800, 150 * 1024) : await comprimiFoto(file, 800);
      } else {
        const v = f.get(campo);
        dati[campo] = tipo === 'number' && v !== '' ? Number(v) : v;
      }
    }
    if (nome === 'storico') {
      dati.kmPercorsi = (dati.kmFinali !== '' && dati.kmIniziali !== '') ? dati.kmFinali - dati.kmIniziali : ''; const prevOp = new Map(parseDettaglio(record?.operatoriDettaglio).map(o => [normNome(o.nome), o])); dati.operatoriDettaglio = JSON.stringify(operatoriDaTesto(dati.operatori).map(o => { const p = { ...prevOp.get(normNome(o.nome)) }; if (o.oreOperatore === undefined) delete p.oreOperatore; return { ...p, ...o }; }));
      if (dati.kmPercorsi !== '' && dati.kmPercorsi < 0) return alert('Km finali minori dei km iniziali: controlla i valori.');
    }
    if (nome === 'rifornimenti' && dati.litri <= 0 && dati.importo > 0)
      if (!confirm('Litri a zero con importo presente: salvare comunque?')) return;
    await salvaRecord(nome, dati, record?.id || null);
    modale.remove(); vai(nome);
  };
}

// ---------- volontari ----------
const CORSI = [
  ['AIB', '🔥'], ['Radio', '📻'], ['Capi', '⛺'], ['BLS', '⛑️'], ['BLSD', '❤️'],
  ['Idro', '🌧️'], ['Neve e ghiaccio', '❄️'], ['Motosega', '🪚'],
  ['Guida mezzi', '🚙'], ['Droni', '🛸'], ['HACCP', '🍲'], ['Segreteria', '🗂️'], ['Sicurezza', '🦺']
];
function medaglieHtml(v) {
  const suoi = Array.isArray(v.corsi) ? v.corsi : [];
  if (!suoi.length) return '<div class="medaglie-vuote">Nessun corso</div>';
  return `<div class="medaglie">${CORSI.filter(([nome]) => suoi.includes(nome))
    .map(([nome, icona]) => `<span class="medaglia" title="${esc(nome)}"><span class="medaglia-icona">${icona}</span><span>${esc(nome)}</span></span>`).join('')}</div>`;
}
// ---------- statistiche volontario (PDF) ----------
function calcolaStatisticheVolontario(v, storico) {
  const chiave = normNome(v.nome);
  const suoi = [];
  for (const s of storico || []) {
    const d = durataOre(s.oraInizio, s.oraFine);
    if (d === null) continue; // stesso criterio di orePerVolontario/scheda
    const op = operatoriServizio(s).find(o => normNome(o.nome) === chiave);
    if (op) suoi.push({ s, op, ore: op.oreOperatore ?? d });
  }
  suoi.sort((a, b) => String(a.s.data || '').localeCompare(String(b.s.data || '')));
  const perTipo = TIPI_SERVIZIO.map(tipo => ({ tipo, servizi: 0, ore: 0 }));
  const ruoli = new Map(), mezzi = new Map();
  let ore = 0, km = 0, conMezzo = 0;
  const ora = Date.now();
  let ultimoMese = 0, ultimoTrimestre = 0;
  for (const { s, op, ore: h } of suoi) {
    ore += h;
    const tipo = TIPI_SERVIZIO.includes(s.tipo) ? s.tipo : 'Altro';
    const riga = perTipo.find(t => t.tipo === tipo);
    riga.servizi++; riga.ore += h;
    const ruoloOp = String(op.ruoloOperativo || op.ruolo || '').trim();
    for (const r of ruoloOp.split(/\s*\+\s*|,/).map(x => x.trim()).filter(Boolean))
      ruoli.set(r, (ruoli.get(r) || 0) + 1);
    const mezzo = String(s.mezzo || '').trim();
    if (mezzo && !/nessun mezzo/i.test(mezzo)) {
      conMezzo++;
      mezzi.set(mezzo, (mezzi.get(mezzo) || 0) + 1);
    }
    const k = Number(s.kmPercorsi);
    if (Number.isFinite(k) && k > 0 && k <= 1000) km += k;
    const quando = Date.parse(s.data);
    if (Number.isFinite(quando)) {
      if (ora - quando <= 30 * 864e5 && quando <= ora) ultimoMese++;
      if (ora - quando <= 90 * 864e5 && quando <= ora) ultimoTrimestre++;
    }
  }
  const mezzoPiuUsato = [...mezzi.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
  return {
    servizi: suoi.length, ore, media: suoi.length ? ore / suoi.length : 0,
    ultimoMese, ultimoTrimestre, perTipo,
    ruoli: [...ruoli.entries()].sort((a, b) => b[1] - a[1]),
    mezzoPiuUsato, km: Math.round(km), conMezzo,
    primo: suoi[0]?.s || null, ultimo: suoi[suoi.length - 1]?.s || null,
    orePattugliamento: perTipo.filter(t => t.tipo.startsWith('Pattugliamento'))
      .reduce((t, r) => t + r.ore, 0)
  };
}
function dataIt(data) {
  const m = String(data || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (data || '—');
}
function profiloVolontario(st) {
  const attivi = st.perTipo.filter(t => t.servizi > 0)
    .sort((a, b) => b.servizi - a.servizi);
  if (!attivi.length)
    return 'Nessun servizio registrato nello storico: il profilo si formerà con i primi servizi svolti.';
  const nome = t => t.tipo === 'Pattugliamento AIB' ? 'pattugliamento AIB'
    : t.tipo.charAt(0).toLowerCase() + t.tipo.slice(1);
  const principali = attivi.slice(0, 2).map(nome).join(' e ');
  const altri = attivi.slice(2, 4).map(nome).join(' e ');
  const meno = attivi[attivi.length - 1];
  let testo = `Dai servizi svolti risulta portato soprattutto per il ${principali}`;
  if (altri) testo += `, con buona presenza in ${altri}`;
  testo += '.';
  if (attivi.length > 2 && meno.servizi < attivi[0].servizi)
    testo += ` Meno impiegato in ${nome(meno)}.`;
  return testo;
}
async function generaPdfStatistiche(v, storico) {
  const st = calcolaStatisticheVolontario(v, storico);
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  // Filigrana: logo grigio come nei report, 20% opacità, dietro a tutto
  try {
    const filigrana = await immagineDataUrl('assets/logo-noe-grigio-report.jpg');
    doc.saveGraphicsState();
    doc.setGState(new doc.GState({ opacity: 0.20 }));
    const lw = 470, lh = lw * 592 / 683;
    doc.addImage(filigrana, 'JPEG', (W - lw) / 2, (H - lh) / 2, lw, lh);
    doc.restoreGraphicsState();
  } catch { /* senza filigrana il documento resta valido */ }
  // Banda blu + striscia gialla piccola
  doc.setFillColor(11, 31, 58); doc.rect(0, 0, W, 78, 'F');
  doc.setFillColor(237, 255, 0); doc.rect(0, 78, W, 10, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(19);
  doc.text('N.O.E. Rieti - Statistiche', W / 2, 48, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text('Protezione Civile - Codice 210', W / 2, 66, { align: 'center' });
  // Nome centrato
  doc.setTextColor(17, 17, 17); doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
  doc.text(String(v.nome || ''), W / 2, 118, { align: 'center' });
  // Informazioni lato destro
  const corsi = Array.isArray(v.corsi) && v.corsi.length ? v.corsi.join(', ') : '—';
  const ruoliTxt = st.ruoli.length
    ? st.ruoli.map(([r, n]) => `${r} ${n}`).join(' - ') : '—';
  const info = [
    `Ruolo: ${v.ruolo || 'VOLONTARIO'}`,
    `Corsi: ${corsi}`,
    `Servizi totali: ${st.servizi}`,
    `Ore totali: ${fmtOre(st.ore)}`,
    `Media: ${st.servizi ? fmtOre(st.media) : '—'}`,
    `Ultimo mese: ${st.ultimoMese} servizi`,
    'Ultimo servizio:',
    st.ultimo ? `${dataIt(st.ultimo.data)} ${st.ultimo.tipo || ''}` : '—',
    'Primo servizio:',
    st.primo ? `${dataIt(st.primo.data)} ${st.primo.tipo || ''}` : '—',
    'Mezzo più usato:', st.mezzoPiuUsato,
    `Km percorsi: ${st.km} km`,
    ruoliTxt
  ];
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
  let iy = 150;
  for (const riga of info)
    for (const parte of doc.splitTextToSize(riga, 205)) { doc.text(parte, 350, iy); iy += 17; }
  // Grafico a tela di ragno centrato, tutti i tipi di servizio
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
  doc.text('Servizi per tipo', 192, 175, { align: 'center' });
  const n = st.perTipo.length, cx = 192, cy = 330, R = 112;
  const max = Math.max(1, ...st.perTipo.map(t => t.servizi));
  const punto = (i, f) => {
    const a = Math.PI / 2 - 2 * Math.PI * i / n;
    return [cx + R * f * Math.cos(a), cy - R * f * Math.sin(a)];
  };
  doc.setLineWidth(0.7);
  for (const ring of [0.25, 0.5, 0.75, 1]) {
    doc.setDrawColor(187, 187, 187);
    for (let i = 0; i < n; i++) {
      const [x1, y1] = punto(i, ring), [x2, y2] = punto((i + 1) % n, ring);
      doc.line(x1, y1, x2, y2);
    }
  }
  doc.setFontSize(7.5);
  st.perTipo.forEach((t, i) => {
    const [x2, y2] = punto(i, 1);
    doc.setDrawColor(187, 187, 187); doc.line(cx, cy, x2, y2);
    const a = Math.PI / 2 - 2 * Math.PI * i / n;
    const lx = cx + (R + 36) * Math.cos(a), ly = cy - (R + 22) * Math.sin(a);
    const righe = doc.splitTextToSize(`${t.tipo} (${t.servizi})`, 64);
    righe.forEach((riga, j) => doc.text(riga, lx, ly + j * 8, { align: 'center' }));
  });
  const vertici = st.perTipo.map((t, i) => punto(i, t.servizi / max));
  doc.saveGraphicsState();
  doc.setGState(new doc.GState({ opacity: 0.35 }));
  doc.setFillColor(243, 86, 15);
  doc.lines(vertici.slice(1).map(([x, y], i) =>
    [x - vertici[i][0], y - vertici[i][1]]), vertici[0][0], vertici[0][1], [1, 1], 'F', true);
  doc.restoreGraphicsState();
  doc.setDrawColor(243, 86, 15); doc.setFillColor(243, 86, 15); doc.setLineWidth(2);
  for (let i = 0; i < n; i++) {
    const [x1, y1] = vertici[i], [x2, y2] = vertici[(i + 1) % n];
    doc.line(x1, y1, x2, y2); doc.circle(x1, y1, 3, 'F');
  }
  // Foto volontario in basso a sinistra, bordo blu
  const fx = 56, fy = H - 78 - 110, fs = 110;
  doc.setFillColor(221, 221, 221); doc.roundedRect(fx, fy, fs, fs, 8, 8, 'F');
  let fotoOk = false;
  if (v.foto && /^data:image\//.test(v.foto)) {
    try {
      const props = doc.getImageProperties(v.foto);
      const scala = Math.min(fs / props.width, fs / props.height);
      const w = props.width * scala, h = props.height * scala;
      doc.addImage(v.foto, fx + (fs - w) / 2, fy + (fs - h) / 2, w, h);
      fotoOk = true;
    } catch { fotoOk = false; }
  }
  if (!fotoOk) {
    doc.setFillColor(102, 102, 102);
    doc.circle(fx + fs / 2, fy + 42, 20, 'F');
    doc.ellipse(fx + fs / 2, fy + 88, 33, 20, 'F');
  }
  doc.setDrawColor(0, 87, 255); doc.setLineWidth(3);
  doc.roundedRect(fx, fy, fs, fs, 8, 8, 'S');
  doc.setTextColor(17, 17, 17); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  doc.text('Foto volontario', fx + fs / 2, fy + fs + 14, { align: 'center' });
  // Riepilogo in basso al centro
  const frequente = [...st.perTipo].sort((a, b) => b.servizi - a.servizi)[0];
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
  doc.text('Riepilogo', 190, H - 175);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
  const riepilogo = [
    'Tipo più frequente:',
    frequente && frequente.servizi ? `${frequente.tipo} (${frequente.servizi})` : '—',
    `Ore pattugliamento: ${fmtOre(st.orePattugliamento)}`,
    `Servizi con mezzo: ${st.conMezzo}/${st.servizi}`,
    `Ultimo trimestre: ${st.ultimoTrimestre}`
  ];
  riepilogo.forEach((riga, i) => doc.text(riga, 190, H - 159 + i * 15));
  // Profilo del volontario in basso a destra, bordo giallo
  const bx = W - 235, by = H - 58 - 132, bw = 195, bh = 132;
  doc.setDrawColor(237, 255, 0); doc.setLineWidth(3);
  doc.roundedRect(bx, by, bw, bh, 8, 8, 'S');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
  doc.text('Profilo del volontario', bx + 10, by + 20);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.splitTextToSize(profiloVolontario(st), bw - 20)
    .forEach((riga, i) => doc.text(riga, bx + 10, by + 38 + i * 12));
  // Piè di pagina sede legale / C.F.
  doc.setFontSize(7.5);
  doc.text('Nucleo Operativo Emergenza - Rieti ODV', 56, H - 42);
  doc.text(`Sede legale: ${SEDE_LEGALE_NOE} - C.F. ${CF_NOE}`, 56, H - 30);
  const nomeFile = 'Statistiche-' + String(v.nome || 'volontario')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-') + '.pdf';
  doc.save(nomeFile);
}
// ---------- tesserino volontario, codice a barre e QR statistiche ----------
// Codice deterministico dall'id record: stabile, diverso per volontario,
// non salvato in Firestore e non modificabile da nessuno (sola lettura).
function codiceTesserino(v) {
  const base = String(v?.id || v?.email || v?.nome || '');
  let h = 14695981039346656037n;
  for (let i = 0; i < base.length; i++) {
    h ^= BigInt(base.charCodeAt(i));
    h = (h * 1099511628211n) & ((1n << 64n) - 1n);
  }
  return '210' + String(h % 10000000000n).padStart(10, '0');
}
function formattaCodiceTesserino(codice) {
  const c = String(codice || '');
  return [c.slice(0, 3), c.slice(3, 7), c.slice(7, 11), c.slice(11)]
    .filter(Boolean).join(' ');
}
const normalizzaCodiceTesserino = c =>
  String(c || '').replace(/\D/g, '');
function trovaVolontarioDaCodice(volontari, codice) {
  const cercato = normalizzaCodiceTesserino(codice);
  if (!cercato) return null;
  return (volontari || []).find(v =>
    normalizzaCodiceTesserino(codiceTesserino(v)) === cercato) || null;
}
function urlStatisticheQr(v) {
  return location.origin + location.pathname +
    '?statistiche=' + encodeURIComponent(codiceTesserino(v));
}
// Code128 (sottoinsiemi B+C per il formato NOE210-0123456789), disegnato
// localmente: nessuna libreria e nessun servizio esterno.
const CODE128_LARGHEZZE = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
function valoriCode128(testo) {
  const t = String(testo);
  const valori = [];
  if (/^\d{4,}$/.test(t)) {
    let resto = t;
    if (t.length % 2) { valori.push(104, t.charCodeAt(0) - 32, 99); resto = t.slice(1); }
    else valori.push(105); // Start C
    for (let i = 0; i < resto.length; i += 2) valori.push(Number(resto.slice(i, i + 2)));
  } else {
    valori.push(104); // Start B
    for (const ch of t) valori.push(ch.charCodeAt(0) - 32);
  }
  let somma = valori[0];
  for (let i = 1; i < valori.length; i++) somma += valori[i] * i;
  valori.push(somma % 103); // carattere di controllo
  valori.push(106); // Stop
  return valori;
}
function moduliCode128(testo) {
  let moduli = '';
  for (const v of valoriCode128(testo)) {
    const larghezze = CODE128_LARGHEZZE[v];
    for (let i = 0; i < larghezze.length; i++)
      moduli += (i % 2 === 0 ? '1' : '0').repeat(Number(larghezze[i]));
  }
  return moduli;
}
// QR locale (byte mode, correzione M, versioni 1-6): matrice di moduli 0/1.
function matriceQr(testo) {
  const bytes = [...new TextEncoder().encode(String(testo))];
  const TABELLA = { 1:[10,1,16], 2:[16,1,28], 3:[26,1,44], 4:[18,2,64], 5:[24,2,86], 6:[16,4,108] };
  let versione = 0;
  for (let v = 1; v <= 6; v++) if (bytes.length <= TABELLA[v][2] - 2) { versione = v; break; }
  if (!versione) throw new Error('Testo troppo lungo per il QR locale');
  const [ecPerBlocco, blocchi, datiTotali] = TABELLA[versione];
  // Flusso dati: modo byte (0100), lunghezza 8 bit, dati, terminatore, pad
  const bit = [];
  const aggiungi = (val, n) => { for (let i = n - 1; i >= 0; i--) bit.push((val >>> i) & 1); };
  aggiungi(0b0100, 4); aggiungi(bytes.length, 8);
  for (const b of bytes) aggiungi(b, 8);
  const capacita = datiTotali * 8;
  for (let i = 0; i < 4 && bit.length < capacita; i++) bit.push(0);
  while (bit.length % 8) bit.push(0);
  const dati = [];
  for (let i = 0; i < bit.length; i += 8)
    dati.push(bit.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0));
  for (let pad = 0xec; dati.length < datiTotali; pad ^= 0xec ^ 0x11) dati.push(pad);
  // Reed-Solomon su GF(256), polinomio primitivo 0x11d
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
  let generatore = [1];
  for (let i = 0; i < ecPerBlocco; i++) {
    const nuovo = new Array(generatore.length + 1).fill(0);
    for (let j = 0; j < generatore.length; j++) {
      nuovo[j] ^= mul(generatore[j], EXP[i]);
      nuovo[j + 1] ^= generatore[j];
    }
    generatore = nuovo;
  }
  const restoEc = blocco => {
    const r = new Array(ecPerBlocco).fill(0);
    for (const b of blocco) {
      const fattore = b ^ r.shift(); r.push(0);
      for (let i = 0; i < ecPerBlocco; i++) r[i] ^= mul(generatore[ecPerBlocco - 1 - i], fattore);
    }
    return r;
  };
  const perBlocco = datiTotali / blocchi;
  const blocchiDati = [], blocchiEc = [];
  for (let i = 0; i < blocchi; i++) {
    const blocco = dati.slice(i * perBlocco, (i + 1) * perBlocco);
    blocchiDati.push(blocco); blocchiEc.push(restoEc(blocco));
  }
  const sequenza = [];
  for (let i = 0; i < perBlocco; i++) for (const b of blocchiDati) sequenza.push(b[i]);
  for (let i = 0; i < ecPerBlocco; i++) for (const b of blocchiEc) sequenza.push(b[i]);
  const bitFinali = [];
  for (const b of sequenza) aggiungiByte(bitFinali, b);
  function aggiungiByte(arr, b) { for (let i = 7; i >= 0; i--) arr.push((b >>> i) & 1); }
  if (versione >= 2) for (let i = 0; i < 7; i++) bitFinali.push(0); // bit residui
  // Matrice e moduli funzione
  const lato = 17 + versione * 4;
  const mod = Array.from({ length: lato }, () => new Array(lato).fill(0));
  const funzione = Array.from({ length: lato }, () => new Array(lato).fill(false));
  const poni = (x, y, val) => { if (x >= 0 && x < lato && y >= 0 && y < lato) { mod[y][x] = val; funzione[y][x] = true; } };
  for (let i = 0; i < lato; i++) { poni(i, 6, i % 2 === 0 ? 1 : 0); poni(6, i, i % 2 === 0 ? 1 : 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      poni(cx + dx, cy + dy, d === 3 || d <= 1 ? 1 : 0);
    }
  };
  finder(3, 3); finder(lato - 4, 3); finder(3, lato - 4);
  const allineamento = { 2:[6,18], 3:[6,22], 4:[6,26], 5:[6,30], 6:[6,34] }[versione] || [];
  for (const cy of allineamento) for (const cx of allineamento) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === lato - 7) || (cx === lato - 7 && cy === 6)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      poni(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1 ? 1 : 0);
  }
  // Riserva informazioni formato e modulo scuro
  for (let i = 0; i <= 5; i++) { poni(8, i, 0); poni(i, 8, 0); }
  poni(8, 7, 0); poni(8, 8, 0); poni(7, 8, 0);
  for (let i = 0; i < 8; i++) poni(lato - 1 - i, 8, 0);
  for (let i = 0; i < 7; i++) poni(8, lato - 1 - i, 0);
  poni(8, lato - 8, 1);
  // Dati a zigzag dal basso a destra, maschera 0: (riga+colonna) pari
  let indice = 0;
  for (let destra = lato - 1; destra >= 1; destra -= 2) {
    if (destra === 6) destra = 5;
    for (let vert = 0; vert < lato; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = destra - j;
        const y = ((destra + 1) & 2) === 0 ? lato - 1 - vert : vert;
        if (!funzione[y][x]) {
          let val = indice < bitFinali.length ? bitFinali[indice++] : 0;
          if ((x + y) % 2 === 0) val ^= 1;
          mod[y][x] = val;
        }
      }
    }
  }
  // Informazioni formato: correzione M (00), maschera 0
  const formatoDati = 0;
  let resto = formatoDati;
  for (let i = 0; i < 10; i++) resto = (resto << 1) ^ ((resto >>> 9) * 0x537);
  const formato = ((formatoDati << 10) | resto) ^ 0x5412;
  const bitFormato = i => (formato >>> i) & 1;
  for (let i = 0; i <= 5; i++) mod[i][8] = bitFormato(i);
  mod[7][8] = bitFormato(6); mod[8][8] = bitFormato(7); mod[8][7] = bitFormato(8);
  for (let i = 9; i < 15; i++) mod[8][14 - i] = bitFormato(i);
  for (let i = 0; i < 8; i++) mod[8][lato - 1 - i] = bitFormato(i);
  for (let i = 8; i < 15; i++) mod[lato - 15 + i][8] = bitFormato(i);
  mod[lato - 8][8] = 1;
  return mod;
}
function disegnaQrPdf(doc, testo, x, y, latoPt) {
  const matrice = matriceQr(testo);
  const n = matrice.length, quiete = 4;
  const modulo = latoPt / (n + quiete * 2);
  doc.setFillColor(255, 255, 255); doc.rect(x, y, latoPt, latoPt, 'F');
  doc.setFillColor(0, 0, 0);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
    if (matrice[r][c]) doc.rect(x + (c + quiete) * modulo, y + (r + quiete) * modulo, modulo + 0.15, modulo + 0.15, 'F');
}
async function fotoRitagliataDataUrl(v, rapporto) {
  if (!v.foto) return null;
  const img = await new Promise((ok, ko) => {
    const i = new Image();
    if (!/^data:/.test(v.foto)) i.crossOrigin = 'anonymous';
    i.onload = () => ok(i); i.onerror = ko; i.src = v.foto;
  });
  let sw = img.naturalWidth, sh = img.naturalHeight, sx = 0, sy = 0;
  if (sw / sh > rapporto) { const nuovo = sh * rapporto; sx = (sw - nuovo) / 2; sw = nuovo; }
  else { const nuovo = sw / rapporto; sy = (sh - nuovo) / 2; sh = nuovo; }
  const canvas = document.createElement('canvas');
  canvas.width = 312; canvas.height = Math.round(312 / rapporto);
  canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.88);
}
async function logoContenutoPdf(doc, percorso, x, y, box) {
  try {
    const data = await immagineDataUrl(percorso);
    const props = doc.getImageProperties(data);
    const scala = Math.min(box / props.width, box / props.height);
    const w = props.width * scala, h = props.height * scala;
    doc.addImage(data, 'PNG', x + (box - w) / 2, y + (box - h) / 2, w, h);
  } catch { /* logo mancante: il tesserino resta valido */ }
}
async function generaPdfTesserino(v) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const mm = 72 / 25.4, cw = 85.6 * mm, ch = 54 * mm; // carta di credito
  const x = (W - cw) / 2;
  const codice = codiceTesserino(v);
  const scadenza = v.scadenzaTesserino || v.scadenza ||
    `31/12/${new Date().getFullYear() + 1}`;
  doc.setTextColor(102, 102, 102); doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text('Tesserino volontario - grandezza carta di credito 85,6 x 54 mm - stampare al 100%',
    W / 2, 60, { align: 'center' });
  // ---------- fronte ----------
  const y = 100;
  doc.saveGraphicsState();
  doc.roundedRect(x, y, cw, ch, 10, 10);
  if (doc.clip) doc.clip();
  doc.setFillColor(255, 255, 255); doc.rect(x, y, cw, ch, 'F');
  try {
    const filigrana = await immagineDataUrl('assets/logo-noe-grigio-report.jpg');
    doc.saveGraphicsState();
    doc.setGState(new doc.GState({ opacity: 0.13 }));
    doc.addImage(filigrana, 'JPEG', x + cw / 2 - 65, y + ch / 2 - 32, 130, 112);
    doc.restoreGraphicsState();
  } catch { /* senza filigrana */ }
  doc.setFillColor(11, 31, 58); doc.rect(x, y, cw, 42, 'F');
  doc.setFillColor(237, 255, 0); doc.rect(x, y + 42, cw, 5, 'F');
  await logoContenutoPdf(doc, 'assets/logo-noe.png', x + 6, y + 4, 34);
  await logoContenutoPdf(doc, 'assets/logo-pc-lazio.png', x + cw - 40, y + 4, 34);
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
  doc.text('N.O.E. Rieti - Protezione Civile', x + cw / 2, y + 20, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  doc.text('Codice 210', x + cw / 2, y + 33, { align: 'center' });
  // Foto verticale più lunga, ritaglio centrale senza deformarla
  const fx = x + 12, fy = y + ch - 12 - 78, fw = 52, fh = 78;
  doc.setFillColor(221, 221, 221); doc.roundedRect(fx, fy, fw, fh, 6, 6, 'F');
  let fotoOk = false;
  try {
    const foto = await fotoRitagliataDataUrl(v, fw / fh);
    if (foto) { doc.addImage(foto, 'JPEG', fx, fy, fw, fh); fotoOk = true; }
  } catch { fotoOk = false; }
  if (!fotoOk) {
    doc.setFillColor(102, 102, 102);
    doc.circle(fx + fw / 2, fy + 26, 12, 'F');
    doc.ellipse(fx + fw / 2, fy + 62, 17, 14, 'F');
  }
  doc.setDrawColor(0, 87, 255); doc.setLineWidth(2);
  doc.roundedRect(fx, fy, fw, fh, 6, 6, 'S');
  // Dati più a destra
  const tx = x + 118;
  let ty = y + 68;
  doc.setTextColor(17, 17, 17); doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  for (const riga of doc.splitTextToSize(String(v.nome || ''), cw - 128)) {
    doc.text(riga, tx, ty); ty += 13;
  }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  const corsi = Array.isArray(v.corsi) && v.corsi.length ? v.corsi.join(', ') : '—';
  const righe = [
    `Ruolo: ${v.ruolo || 'VOLONTARIO'}`,
    `Corsi: ${corsi}`,
    ...(v.gruppoSanguigno ? [`Gruppo sanguigno: ${v.gruppoSanguigno}`] : []),
    `Scadenza: ${dataIt(scadenza)}`
  ];
  for (const riga of righe)
    for (const parte of doc.splitTextToSize(riga, cw - 128)) { doc.text(parte, tx, ty); ty += 13; }
  doc.restoreGraphicsState();
  doc.setDrawColor(11, 31, 58); doc.setLineWidth(1);
  doc.roundedRect(x, y, cw, ch, 10, 10, 'S');
  // ---------- retro ----------
  const y2 = y + ch + 50;
  doc.saveGraphicsState();
  doc.roundedRect(x, y2, cw, ch, 10, 10);
  if (doc.clip) doc.clip();
  doc.setFillColor(11, 31, 58); doc.rect(x, y2, cw, ch, 'F');
  doc.setFillColor(237, 255, 0); doc.rect(x, y2, cw, 8, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
  doc.text('Nucleo Operativo Emergenza - Rieti ODV', x + cw / 2, y2 + 24, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  doc.text(`Via Luigi Padronetti s.n.c., 02100 Rieti (RI) - C.F. ${CF_NOE}`,
    x + cw / 2, y2 + 36, { align: 'center' });
  // Codice a barre Code128 al centro su fondo bianco
  const bx = x + 12, by = y2 + 44, bw = cw - 24, bh = 42;
  doc.setFillColor(255, 255, 255); doc.roundedRect(bx, by, bw, bh, 6, 6, 'F');
  const moduli = moduliCode128(codice);
  const quiete = 10, modulo = bw / (moduli.length + quiete * 2);
  doc.setFillColor(0, 0, 0);
  for (let i = 0; i < moduli.length; i++)
    if (moduli[i] === '1')
      doc.rect(bx + (quiete + i) * modulo, by + 5, modulo + 0.1, 26, 'F');
  doc.setTextColor(17, 17, 17); doc.setFontSize(7);
  doc.text(formattaCodiceTesserino(codice), x + cw / 2, by + 39, { align: 'center' });
  doc.setTextColor(255, 255, 255); doc.setFontSize(7);
  doc.text('In caso di ritrovamento contattare il Nucleo', x + cw / 2 - 18, y2 + ch - 24, { align: 'center' });
  doc.text('Tesserino personale, non cedibile', x + cw / 2 - 18, y2 + ch - 13, { align: 'center' });
  // QR piccolo in basso a destra: statistiche del volontario (dopo accesso)
  disegnaQrPdf(doc, urlStatisticheQr(v), x + cw - 52, y2 + ch - 52, 42);
  doc.restoreGraphicsState();
  doc.setDrawColor(11, 31, 58); doc.setLineWidth(1);
  doc.roundedRect(x, y2, cw, ch, 10, 10, 'S');
  doc.setTextColor(102, 102, 102); doc.setFontSize(9);
  doc.text('Fronte sopra, retro sotto - ritagliare lungo il bordo',
    W / 2, y2 + ch + 24, { align: 'center' });
  const nomeFile = 'Tesserino-' + String(v.nome || 'volontario')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-') + '.pdf';
  doc.save(nomeFile);
}
// Download statistiche da QR: solo dopo accesso approvato, nessun dato esposto prima
let downloadQrInCorso = false;
async function gestisciDownloadStatisticheQr() {
  const codice = new URLSearchParams(location.search).get('statistiche');
  if (!codice || downloadQrInCorso || feedbackBloccante) return;
  downloadQrInCorso = true;
  try {
    const [volontari, storico] = await Promise.all(
      [leggiSezione('volontari'), leggiSezione('storico')]);
    const v = trovaVolontarioDaCodice(volontari, codice);
    if (!v) { alert('Codice tesserino non trovato: statistiche non scaricate.'); return; }
    if (!puoScaricareStatistiche(v)) {
      alert('Puoi scaricare solo le tue statistiche. Per quelle di un altro volontario serve un responsabile.');
      const url = new URL(location.href);
      url.searchParams.delete('statistiche');
      history.replaceState(null, '', url);
      return;
    }
    await generaPdfStatistiche(v, storico);
    const url = new URL(location.href);
    url.searchParams.delete('statistiche');
    history.replaceState(null, '', url);
  } catch (err) {
    alert('Errore download statistiche: ' + (err.message || err));
  } finally { downloadQrInCorso = false; }
}
async function vistaVolontari() {
  const [volontari, storico] = await Promise.all([leggiSezione('volontari'), leggiSezione('storico')]);
  const ore = new Map(orePerVolontario(storico).map(v => [normNome(v.nome), v]));
  $('#contenuto').innerHTML = `<h2>Volontari</h2>
    <section class="carta ricerca-codice">
      <h3>Ricerca codice tesserino</h3>
      <p class="muted">Inserisci o incolla il codice numerico del tesserino, oppure scansionalo con la fotocamera.</p>
      <input id="codice-tesserino" type="text" inputmode="numeric" autocomplete="off"
        placeholder="Es. 210 4829 1735 06">
      <div class="azioni">
        <button class="btn" id="cerca-codice">Cerca codice</button>
        <button class="btn secondario" id="scansiona-codice" hidden>Scansiona con fotocamera</button>
      </div>
      <video id="video-scansione" playsinline muted hidden
        style="width:100%;border-radius:.8rem;margin-top:.7rem"></video>
      <div id="risultato-codice"></div>
    </section>
    <input class="ricerca" id="cerca" type="search" placeholder="Cerca volontario…"><div id="lista"></div>`;
  const mostraRisultatoCodice = codice => {
    const box = $('#risultato-codice');
    const v = trovaVolontarioDaCodice(volontari, codice);
    if (!v) {
      box.innerHTML = `<p class="errore" style="margin-top:.7rem">Codice tesserino non trovato. Controlla le cifre e riprova.</p>`;
      return;
    }
    const st = calcolaStatisticheVolontario(v, storico);
    box.innerHTML = `<article class="scheda" style="margin-top:.7rem">
      ${v.foto ? `<img class="foto" src="${v.foto}" alt="Foto ${esc(v.nome)}" style="max-width:140px">` : ''}
      <h3>${esc(v.nome)} <span class="badge giallo">${esc(v.ruolo || '')}</span></h3>
      <p>Corsi: ${esc(Array.isArray(v.corsi) && v.corsi.length ? v.corsi.join(', ') : '—')}</p>
      ${isManager() ? `<p>Gruppo sanguigno: ${esc(v.gruppoSanguigno || '—')}</p>` : ''}
      <p><strong>${st.servizi}</strong> servizi · <strong>${fmtOre(st.ore)}</strong> totali</p>
      <p><strong>Tipo di volontario:</strong> ${esc(profiloVolontario(st))}</p>
      <div class="codice-tesserino-box">
        <div class="codice-tesserino-testa"><span>Codice tesserino</span><span>non modificabile</span></div>
        <div class="codice-tesserino-numero">${esc(formattaCodiceTesserino(codiceTesserino(v)))}</div>
      </div>
    </article>`;
  };
  $('#cerca-codice').onclick = () => mostraRisultatoCodice($('#codice-tesserino').value);
  $('#codice-tesserino').addEventListener('keydown', e => {
    if (e.key === 'Enter') mostraRisultatoCodice(e.target.value);
  });
  if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia) {
    const btnScan = $('#scansiona-codice');
    btnScan.hidden = false;
    btnScan.onclick = async () => {
      const video = $('#video-scansione');
      let stream = null, timer = null;
      const ferma = () => {
        if (timer) clearInterval(timer);
        stream?.getTracks().forEach(t => t.stop());
        video.hidden = true; btnScan.disabled = false; btnScan.textContent = 'Scansiona con fotocamera';
      };
      try {
        const detector = new BarcodeDetector({ formats: ['code_128', 'qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia(
          { video: { facingMode: 'environment' }, audio: false });
        video.srcObject = stream; video.hidden = false;
        await video.play();
        btnScan.disabled = true; btnScan.textContent = 'Scansione in corso…';
        timer = setInterval(async () => {
          try {
            const trovati = await detector.detect(video);
            if (!trovati.length) return;
            let valore = trovati[0].rawValue || '';
            try {
              const param = new URL(valore).searchParams.get('statistiche');
              if (param) valore = param;
            } catch { /* codice a barre numerico */ }
            $('#codice-tesserino').value = formattaCodiceTesserino(normalizzaCodiceTesserino(valore));
            ferma();
            mostraRisultatoCodice(valore);
          } catch { /* fotogramma non leggibile: continua */ }
        }, 350);
        setTimeout(() => { if (timer) { ferma(); } }, 60000);
      } catch (err) {
        ferma();
        alert('Fotocamera non disponibile: inserisci il codice a mano.');
      }
    };
  }
  const disegna = filtro => {
    $('#lista').innerHTML = volontari
      .filter(v => v.nome.toLowerCase().includes(filtro.toLowerCase()))
      .map(v => {
        const o = ore.get(normNome(v.nome)) || { servizi: 0, ore: 0 };
        const sensibili = isManager();
        return `<article class="scheda">
          <div class="volontario-top">
            ${v.foto ? `<div class="foto-volontario"><img class="foto" src="${v.foto}" alt="Foto ${esc(v.nome)}"></div>` : '<div></div>'}
            ${isManager() && v.foto && !accountSedeH24(v.nome) && esitoVisoFotoEsistenti.get(v.id) === false ? '<p class="errore"><strong>Foto senza viso: da sostituire</strong></p>' : ''}
            <div class="medaglie-box"><strong>Corsi</strong>${medaglieHtml(v)}</div>
          </div>
          <h3>${esc(v.nome)} <span class="badge giallo">${esc(v.ruolo || '')}</span></h3>
          <p><strong>${o.servizi}</strong> servizi · <strong>${fmtOre(o.ore)}</strong> totali</p>
          ${sensibili ? `<p class="muted">${esc(v.telefono || '')} · ${esc(v.email || '')}<br>
            CF ${esc(v.codiceFiscale || '—')} · Gruppo sanguigno ${esc(v.gruppoSanguigno || '—')}</p>
            <p class="muted">${esc(v.note || '')}</p>`
          : `<p class="muted">Contatti riservati ai responsabili.</p>`}
          <div class="codice-tesserino-box">
            <div class="codice-tesserino-testa"><span>Codice tesserino</span><span>non modificabile</span></div>
            <div class="codice-tesserino-numero">${esc(formattaCodiceTesserino(codiceTesserino(v)))}</div>
          </div>
          <div class="azioni">${puoScaricareStatistiche(v) ? `<button class="btn btn-pdf-volontario piccolo" data-statistiche="${v.id}">Statistiche PDF</button>` : ''}
          ${puoScaricareTesserino(v) ? `<button class="btn btn-pdf-volontario piccolo" data-tesserino="${v.id}">Tesserino PDF</button>` : ''}
          ${isManager() ? `<button class="btn secondario piccolo" data-ruolo="${v.id}">Cambia ruolo</button>
            <button class="btn secondario piccolo" data-corsi="${v.id}">Corsi</button>
            <button class="btn secondario piccolo" data-modifica-volontario="${v.id}">Modifica scheda</button>` : ''}</div>
        </article>`;
      }).join('') || '<p class="muted">Nessun volontario.</p>';
    document.querySelectorAll('[data-statistiche]').forEach(b => b.onclick = async () => {
      const v = volontari.find(x => x.id === b.dataset.statistiche);
      if (!v || b.disabled || !puoScaricareStatistiche(v)) return;
      b.disabled = true; const testo = b.textContent; b.textContent = 'Creazione PDF…';
      try { await generaPdfStatistiche(v, storico); }
      catch (err) { alert('Errore creazione statistiche: ' + (err.message || err)); }
      b.disabled = false; b.textContent = testo;
    });
    document.querySelectorAll('[data-tesserino]').forEach(b => b.onclick = async () => {
      const v = volontari.find(x => x.id === b.dataset.tesserino);
      if (!v || b.disabled || !puoScaricareTesserino(v)) return;
      b.disabled = true; const testo = b.textContent; b.textContent = 'Creazione PDF…';
      try { await generaPdfTesserino(v); }
      catch (err) { alert('Errore creazione tesserino: ' + (err.message || err)); }
      b.disabled = false; b.textContent = testo;
    });
    document.querySelectorAll('[data-ruolo]').forEach(b => b.onclick = () => {   const v = volontari.find(x => x.id === b.dataset.ruolo);   if (!v) return;   const modale = apriModale(`Ruolo di ${v.nome}`, `     <form id="form-ruolo">       <label>Nuovo ruolo<select name="ruolo">${RUOLI.map(r => `<option value="${r}"${r === v.ruolo ? ' selected' : ''}>${r}</option>`).join('')}</select></label>       <p class="muted">Il salvataggio aggiorna la scheda volontario e l'utente registrato collegato, da cui derivano i permessi.</p>       <button class="btn" type="submit">Salva ruolo</button>     </form>`);   modale.querySelector('#form-ruolo').onsubmit = async e => {     e.preventDefault();     const ruolo = new FormData(e.target).get('ruolo');     try {       await salvaRecord('volontari', { ...v, ruolo }, v.id);       const utenti = await leggiSezione('users', true);       const email = (v.email || '').trim().toLowerCase();       const utente = utenti.find(u => email && (u.email || '').trim().toLowerCase() === email)         || utenti.find(u => (u.nome || '').trim().toLowerCase() === (v.nome || '').trim().toLowerCase());       if (!utente) throw new Error('scheda volontario aggiornata, ma nessun utente registrato collegato per email o nome: permessi non aggiornati');       await salvaRecord('users', { ...utente, ruolo }, utente.id);       cache.delete('volontari');       modale.close();       vai('volontari');       alert(`Ruolo di ${v.nome} salvato: ${ruolo}. Permessi aggiornati.`);     } catch (err) {       cache.delete('volontari');       alert('Errore salvataggio ruolo: ' + (err.message || err));     }   }; });
    document.querySelectorAll('[data-modifica-volontario]').forEach(b => b.onclick = () => {
      const v = volontari.find(x => x.id === b.dataset.modificaVolontario);
      const suoi = Array.isArray(v.corsi) ? v.corsi : [];
      const modale = apriModale(`Modifica scheda di ${v.nome}`, `
        <form id="form-volontario">
          <label>Nome e cognome <input name="nome" value="${esc(v.nome || '')}" required></label>
          <label>Telefono <input name="telefono" value="${esc(v.telefono || '')}" inputmode="tel"></label>
          <label>Email <input value="${esc(v.email || '')}" readonly></label>
          <label>Codice fiscale <input name="codiceFiscale" value="${esc(v.codiceFiscale || '')}" maxlength="16" style="text-transform:uppercase"></label>
          <label>Gruppo sanguigno <input name="gruppoSanguigno" value="${esc(v.gruppoSanguigno || '')}"></label>
          <label>Foto <input type="file" name="foto" accept="image/*"></label>
          <label>Note <textarea name="note" rows="3">${esc(v.note || '')}</textarea></label>
          <strong>Corsi</strong>
          ${CORSI.map(([nome, icona]) => `<label class="corso-check"><input type="checkbox" name="corso" value="${esc(nome)}" ${suoi.includes(nome) ? 'checked' : ''}> ${icona} ${esc(nome)}</label>`).join('')}
          <button class="btn" type="submit">Salva scheda</button>
        </form>`);
      modale.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const f = new FormData(e.target);
        const { id, ...dati } = v;
        dati.nome = f.get('nome');
        dati.telefono = f.get('telefono');
        dati.codiceFiscale = String(f.get('codiceFiscale') || '').toUpperCase();
        dati.gruppoSanguigno = f.get('gruppoSanguigno');
        dati.note = f.get('note');
        dati.corsi = [...e.target.querySelectorAll('input[name=corso]:checked')].map(x => x.value);
        const foto = f.get('foto');
        try {
          if (foto && foto.size) dati.foto = await fotoVolontarioValidata(foto, dati.nome || v.nome);
        } catch (err) { return alert(err.message); }
        await salvaRecord('volontari', dati, id);
        modale.remove(); vai('volontari');
      };
    });
    document.querySelectorAll('[data-corsi]').forEach(b => b.onclick = () => {
      const v = volontari.find(x => x.id === b.dataset.corsi);
      const suoi = Array.isArray(v.corsi) ? v.corsi : [];
      const modale = apriModale(`Corsi di ${v.nome}`, `
        <form id="form-corsi">
          ${CORSI.map(([nome, icona]) => `<label class="corso-check"><input type="checkbox" name="corso" value="${esc(nome)}" ${suoi.includes(nome) ? 'checked' : ''}> ${icona} ${esc(nome)}</label>`).join('')}
          <button class="btn" type="submit">Salva corsi</button>
        </form>`);
      modale.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const corsi = [...e.target.querySelectorAll('input[name=corso]:checked')].map(x => x.value);
        const { id, ...dati } = v;
        await salvaRecord('volontari', { ...dati, corsi }, id);
        modale.remove(); vai('volontari');
      };
    });
  };
  disegna('');
  $('#cerca').oninput = e => disegna(e.target.value);
  if (isManager()) {
    // Controllo in sottofondo, uno alla volta, delle foto già presenti:
    // segnala soltanto, non cancella né modifica nulla.
    (async () => {
      for (const v of volontari) {
        if (!v.foto || accountSedeH24(v.nome) || esitoVisoFotoEsistenti.has(v.id)) continue;
        try { esitoVisoFotoEsistenti.set(v.id, await contieneViso(v.foto)); }
        catch { esitoVisoFotoEsistenti.set(v.id, null); }
        if (esitoVisoFotoEsistenti.get(v.id) === false && sezione === 'volontari') {
          const cerca = $('#cerca');
          if (cerca) disegna(cerca.value);
        }
        await new Promise(r => setTimeout(r, 60));
        if (sezione !== 'volontari') break;
      }
    })();
  }
}
// ---------- turni / servizi ----------
function schedaTurno(t) {
  return `<article class="scheda"><h3>${esc(t.data)} ${esc(t.oraInizio || '')} · ${esc(t.tipo || 'Servizio')}</h3>
    <p>${esc(t.mezzo || 'Senza mezzo')} · km iniziali ${esc(t.kmIniziali ?? '—')}</p>
    <p>${esc(t.operatori || '')}</p><p class="muted">${esc(t.motivazione || '')}</p></article>`;
}
async function vistaTurni() {
  const turni = await leggiSezione('turni', true);
  $('#contenuto').innerHTML = `
    <div class="riga"><h2>Turni / servizi</h2><div class="spazio"></div>
    <button class="btn" id="apri">+ Apri servizio</button></div>
    ${turni.length ? turni.map(t => schedaTurno(t) + `
      <div class="azioni" style="margin:-.4rem 0 1rem">
        <button class="btn piccolo" data-chiudi="${t.id}">Chiudi servizio</button>
        ${isSuper() ? `<button class="btn pericolo piccolo" data-elimina="${t.id}">Elimina turno</button>` : ''}
      </div>`).join('') : '<p class="muted">Nessun servizio aperto.</p>'}`;
  $('#apri').onclick = moduloApriServizio;
  document.querySelectorAll('[data-chiudi]').forEach(b => b.onclick = () =>
    moduloChiudiServizio(turni.find(t => t.id === b.dataset.chiudi)));
  document.querySelectorAll('[data-elimina]').forEach(b => b.onclick = async () => {
    if (true) /* conferma rimossa temporaneamente per correzione servizio */ { await eliminaRecord('turni', b.dataset.elimina); vai('turni'); }
  });
}
async function moduloApriServizio() {
  const [volontari, mezzi] = await Promise.all([leggiSezione('volontari'), leggiSezione('mezzi')]);
  const selezionabili = volontari.filter(v => !/H24/i.test(v.nome));
  const modale = apriModale('Apri servizio', `
  <form id="form-apri">
    <label>Data <input type="date" name="data" value="${oggi()}" required></label>
    <label>Ora inizio <input type="time" name="oraInizio" value="${new Date().toTimeString().slice(0,5)}" required></label>
    <label>Tipo <select name="tipo">${TIPI_SERVIZIO.map(t => `<option>${t}</option>`).join('')}</select></label>
    <label>Mezzo <select name="mezzo" id="mezzo"><option value="">Nessun mezzo</option>
      ${mezzi.map(m => `<option value="${esc(m.nome)}" data-km="${esc(m.km ?? '')}">${esc(m.nome)}</option>`).join('')}</select></label>
    <label>Km iniziali <input type="number" name="kmIniziali" id="kmIniziali" step="1"></label>
    <label>Motivazione <textarea name="motivazione"></textarea></label>
    <h3>Operatori e ruoli nel servizio</h3>
    ${selezionabili.map((v, i) => `
      <div class="volontario-ruoli">
        <label style="display:flex;gap:.6rem;align-items:center">
          <input type="checkbox" name="presente" value="${i}" style="width:24px;height:24px;min-height:24px;accent-color:var(--giallo)">
          ${esc(v.nome)}</label>
        <div class="caselle-ruolo">
          ${RUOLI_OPERATIVI.map(r => `<label class="casella-ruolo">
            <input type="checkbox" name="ruolo-${i}" value="${esc(r)}">
            ${r === 'Caposquadra' ? 'Caposquadra (responsabile servizio)' : esc(r)}</label>`).join('')}
        </div>
      </div>`).join('')}
    <button class="btn" type="submit">Apri servizio</button>
  </form>`);
  const mezzoSel = modale.querySelector('#mezzo');
  mezzoSel.onchange = () => {
    const km = mezzoSel.selectedOptions[0]?.dataset.km;
    if (km) modale.querySelector('#kmIniziali').value = km;
  };
  modale.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const presenti = f.getAll('presente').map(Number);
    if (!presenti.length) return alert('Seleziona almeno un operatore.');
    const dettaglio = [];
    for (const i of presenti) {
      const ruoli = f.getAll(`ruolo-${i}`);
      if (!ruoli.length) return alert(`Assegna almeno un ruolo a ${selezionabili[i].nome}.`);
      dettaglio.push({ nome: selezionabili[i].nome, ruoloOperativo: ruoli.join(' + '), mansioniSpuntate: true });
    }
    const mancaCapo = !dettaglio.some(d => d.ruoloOperativo.includes('Caposquadra'));
    const mancaAutista = f.get('mezzo') && !dettaglio.some(d => d.ruoloOperativo.includes('Autista'));
    if ((mancaCapo || mancaAutista) &&
        !confirm(`Attenzione: ${mancaCapo ? 'manca il Caposquadra' : ''}${mancaCapo && mancaAutista ? ' e ' : ''}${mancaAutista ? 'manca l\'Autista' : ''}. Aprire comunque?`)) return;
    const btnApri = e.target.querySelector('button[type="submit"]');
    if (btnApri.disabled) return;
    btnApri.disabled = true; btnApri.textContent = 'Apertura in corso…';
    await salvaRecord('turni', {
      data: f.get('data'), oraInizio: f.get('oraInizio'), tipo: f.get('tipo'),
      mezzo: f.get('mezzo'), kmIniziali: f.get('kmIniziali') === '' ? '' : Number(f.get('kmIniziali')),
      motivazione: f.get('motivazione'), stato: 'Aperto',
      operatori: dettaglio.map(d => `${d.nome} (${d.ruoloOperativo})`).join(', '),
      operatoriDettaglio: JSON.stringify(dettaglio)
    });
    modale.remove(); vai('turni');
  };
}
async function aggiornaKmMezzoDaChiusura(mezzoTesto, kmFinali) {
  if (kmFinali === '' || kmFinali == null || !mezzoTesto || /nessun mezzo/i.test(mezzoTesto)) return;
  const mezzi = await leggiSezione('mezzi', true);
  const testo = String(mezzoTesto).toLowerCase();
  const mezzo = mezzi.find(m => (m.targa && testo.includes(String(m.targa).toLowerCase())) ||
    (m.nome && testo.includes(String(m.nome).toLowerCase())));
  if (!mezzo || Number(kmFinali) < Number(mezzo.km || 0)) return;
  await fs.updateDoc(fs.doc(db, 'mezzi', mezzo.id),
    { km: Number(kmFinali), aggiornatoIl: new Date().toISOString(), aggiornatoDa: profilo?.nome || '' });
  cache.delete('mezzi');
}
function moduloChiudiServizio(t) {
  const modale = apriModale('Chiudi servizio', `
  <form id="form-chiudi">
    <p>${esc(t.data)} ${esc(t.oraInizio)} · ${esc(t.tipo)} · ${esc(t.mezzo || 'Senza mezzo')}</p>
    <p>${esc(t.operatori || '')}</p>
    <label>Ora fine <input type="time" name="oraFine" value="${new Date().toTimeString().slice(0,5)}" required></label>
    <label>Km finali <input type="number" name="kmFinali" step="1" value="${esc(t.kmIniziali ?? '')}"></label>
    <label>Note fine servizio <textarea name="noteChiusura"></textarea></label>
    <button class="btn" type="submit">Chiudi e salva nello storico</button>
  </form>`);
  modale.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const kmFinali = f.get('kmFinali') === '' ? '' : Number(f.get('kmFinali'));
    if (kmFinali !== '' && t.kmIniziali !== '' && kmFinali < t.kmIniziali)
      return alert('Km finali minori dei km iniziali: controlla i valori.');
    const kmPercorsi = (kmFinali !== '' && t.kmIniziali !== '') ? kmFinali - t.kmIniziali : '';
    if (kmPercorsi > 600 && !confirm(`Percorrenza di ${kmPercorsi} km: sembra molto alta. Confermi?`)) return;
    const btnChiudi = e.target.querySelector('button[type="submit"]');
    if (btnChiudi.disabled) return;
    btnChiudi.disabled = true; btnChiudi.textContent = 'Chiusura in corso…';
    const { id, ...dati } = t;
    await salvaRecord('storico', { ...dati, oraFine: f.get('oraFine'), dataFine: oggi(),
      kmFinali, kmPercorsi, noteChiusura: f.get('noteChiusura'), stato: 'Chiuso' });
    await aggiornaKmMezzoDaChiusura(t.mezzo, kmFinali);
    await eliminaRecord('turni', id);
    modale.remove(); vai('storico');
  };
}
// ---------- rubrica e documentazione ----------
async function vistaRubrica() {
  const voci = [...await leggiSezione('rubrica')].sort((a, b) => (a.ordine || 0) - (b.ordine || 0));
  if (!voci.some(v => String(v.telefono).replace(/\D/g,'').endsWith('3793954151')))
    voci.splice(1, 0, { id:'reperibilita-h24', nome:'Reperibilità H24 N.O.E. Rieti', telefono:'379 395 4151', ordine:2 });
  $('#contenuto').innerHTML = `<h2>Rubrica Emergenza</h2>
    <input class="ricerca" id="cerca" type="search" placeholder="Cerca ente…"><div id="lista"></div>`;
  const disegna = filtro => {
    $('#lista').innerHTML = voci.filter(v => v.nome.toLowerCase().includes(filtro.toLowerCase()))
      .map(v => `<article class="scheda"><div class="riga"><div>
        <h3>${esc(String(v.telefono).replace(/\D/g,'').endsWith('3793954151') && !/H24/i.test(v.nome) ? v.nome.replace(/reperibilit\u00e0/i,'Reperibilità H24') + (/reperibilit/i.test(v.nome)?'':' — Reperibilità H24') : v.nome)}</h3><p class="muted">${esc(v.telefono)}</p></div>
        <div class="spazio"></div>
        <a class="btn" href="tel:${esc(String(v.telefono).replace(/[^+\d]/g,''))}">Chiama</a></div></article>`).join('')
      || '<p class="muted">Nessuna voce.</p>';
  };
  disegna('');
  $('#cerca').oninput = e => disegna(e.target.value);
}
const DOCUMENTI_STATICI = [
  { titolo: 'Manuale Operativo N.O.E. Rieti 210', file: 'documenti/Manuale_Operativo_NOE_Rieti_210.pdf' },
  { titolo: 'Modulo 1 — Dimissioni Socio Volontario', file: 'documenti/Modulo_1_Dimissioni_Socio_Volontario_NOE_Rieti.pdf' },
  { titolo: 'Modulo 2 — Dimissioni Carica Consiglio Direttivo', file: 'documenti/Modulo_2_Dimissioni_Carica_Consiglio_Direttivo_NOE_Rieti.pdf' },
  { titolo: 'Richiesta Articolo 39', file: 'documenti/Richiesta_Articolo_39_NOE_Rieti_v4.pdf', nota: 'Deve essere approvato, firmato e timbrato dal Presidente.' }
];
async function vistaDocumentazione() {
  const documenti = await leggiSezione('documentazione');
  // Documenti riservati: letti solo dal Creatore App (RESP. APP),
  // gli altri ruoli non li vedono e le regole Firestore li negano.
  let riservati = [];
  if (isCreatore()) {
    try { riservati = await leggiSezione('documentiRespApp', true); } catch (e) { riservati = []; }
  }
  const tuttiCaricati = [...riservati.map(d => ({ ...d, riservato: true })), ...documenti];
  $('#contenuto').innerHTML = `
    <div class="riga"><h2>Documentazione</h2><div class="spazio"></div>
    ${isManager() ? '<button class="btn" id="carica-doc">+ Carica documento</button>' : ''}</div>
    <input class="ricerca" id="cerca" type="search" placeholder="Cerca documento…"><div id="lista"></div>`;
  const disegna = filtro => {
    const statici = DOCUMENTI_STATICI.filter(d => d.titolo.toLowerCase().includes(filtro.toLowerCase()))
      .map(d => `<article class="scheda"><h3>${esc(d.titolo)}</h3>${d.nota ? `<p class="attenzione"><strong>${esc(d.nota)}</strong></p>` : ''}
        <div class="azioni"><a class="btn piccolo" href="${d.file}" target="_blank" rel="noopener">Apri</a>
        <a class="btn secondario piccolo" href="${d.file}" download>Scarica</a></div></article>`);
    const caricati = tuttiCaricati.filter(d => (d.titolo || '').toLowerCase().includes(filtro.toLowerCase()))
      .map(d => `<article class="scheda"><h3>${esc(d.titolo)}</h3>${d.nota ? `<p class="attenzione"><strong>${esc(d.nota)}</strong></p>` : ''}
        <p class="muted">${d.riservato ? '<span class="badge giallo">Solo Responsabile App</span> ' : ''}${esc(d.dataCaricamento || '')} · ${esc(d.fileName || '')}</p>
        <div class="azioni">
          <button class="btn piccolo" data-apri="${d.id}">Apri</button>
          <button class="btn secondario piccolo" data-scarica="${d.id}">Scarica</button>
          ${isManager() && !d.riservato ? `<button class="btn pericolo piccolo" data-elimina="${d.id}">Elimina</button>` : ''}
        </div></article>`);
    $('#lista').innerHTML = [...statici, ...caricati].join('') || '<p class="muted">Nessun documento.</p>';
    document.querySelectorAll('[data-scarica]').forEach(b => b.onclick = () => {
      const d = tuttiCaricati.find(x => x.id === b.dataset.scarica);
      scaricaBase64(d.fileUrl, d.fileName || 'documento.pdf');
    });
    document.querySelectorAll('[data-apri]').forEach(b => b.onclick = () => {
      const d = tuttiCaricati.find(x => x.id === b.dataset.apri);
      const w = window.open(); w.document.write(`<iframe src="${d.fileUrl}" style="border:0;width:100%;height:100vh"></iframe>`);
    });
    document.querySelectorAll('[data-elimina]').forEach(b => b.onclick = async () => {
      if (confirm('Eliminare il documento? Andrà nel cestino.')) {
        await eliminaRecord('documentazione', b.dataset.elimina); vai('documentazione');
      }
    });
    document.querySelectorAll('[data-modifica-volontario]').forEach(b => b.onclick = () => {
      const v = volontari.find(x => x.id === b.dataset.modificaVolontario);
      const suoi = Array.isArray(v.corsi) ? v.corsi : [];
      const modale = apriModale(`Modifica scheda di ${v.nome}`, `
        <form id="form-volontario">
          <label>Nome e cognome <input name="nome" value="${esc(v.nome || '')}" required></label>
          <label>Telefono <input name="telefono" value="${esc(v.telefono || '')}" inputmode="tel"></label>
          <label>Email <input value="${esc(v.email || '')}" readonly></label>
          <label>Codice fiscale <input name="codiceFiscale" value="${esc(v.codiceFiscale || '')}" maxlength="16" style="text-transform:uppercase"></label>
          <label>Gruppo sanguigno <input name="gruppoSanguigno" value="${esc(v.gruppoSanguigno || '')}"></label>
          <label>Foto <input type="file" name="foto" accept="image/*"></label>
          <label>Note <textarea name="note" rows="3">${esc(v.note || '')}</textarea></label>
          <strong>Corsi</strong>
          ${CORSI.map(([nome, icona]) => `<label class="corso-check"><input type="checkbox" name="corso" value="${esc(nome)}" ${suoi.includes(nome) ? 'checked' : ''}> ${icona} ${esc(nome)}</label>`).join('')}
          <button class="btn" type="submit">Salva scheda</button>
        </form>`);
      modale.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const f = new FormData(e.target);
        const { id, ...dati } = v;
        dati.nome = f.get('nome');
        dati.telefono = f.get('telefono');
        dati.codiceFiscale = String(f.get('codiceFiscale') || '').toUpperCase();
        dati.gruppoSanguigno = f.get('gruppoSanguigno');
        dati.note = f.get('note');
        dati.corsi = [...e.target.querySelectorAll('input[name=corso]:checked')].map(x => x.value);
        const foto = f.get('foto');
        try {
          if (foto && foto.size) dati.foto = await fotoVolontarioValidata(foto, dati.nome || v.nome);
        } catch (err) { return alert(err.message); }
        await salvaRecord('volontari', dati, id);
        modale.remove(); vai('volontari');
      };
    });
    document.querySelectorAll('[data-corsi]').forEach(b => b.onclick = () => {
      const v = volontari.find(x => x.id === b.dataset.corsi);
      const suoi = Array.isArray(v.corsi) ? v.corsi : [];
      const modale = apriModale(`Corsi di ${v.nome}`, `
        <form id="form-corsi">
          ${CORSI.map(([nome, icona]) => `<label class="corso-check"><input type="checkbox" name="corso" value="${esc(nome)}" ${suoi.includes(nome) ? 'checked' : ''}> ${icona} ${esc(nome)}</label>`).join('')}
          <button class="btn" type="submit">Salva corsi</button>
        </form>`);
      modale.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const corsi = [...e.target.querySelectorAll('input[name=corso]:checked')].map(x => x.value);
        const { id, ...dati } = v;
        await salvaRecord('volontari', { ...dati, corsi }, id);
        modale.remove(); vai('volontari');
      };
    });
  };
  disegna('');
  $('#cerca').oninput = e => disegna(e.target.value);
  const carica = $('#carica-doc');
  if (carica) carica.onclick = () => {
    const modale = apriModale('Carica documento', `
      <form id="form-doc">
        <label>Titolo <input name="titolo" required></label>
        <label>File PDF o immagine (max ${Math.round(LIMITE_PDF_BYTE/1024)} KB)
          <input type="file" name="file" accept="application/pdf,image/*" required></label>
        <button class="btn" type="submit">Carica</button>
      </form>`);
    modale.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(e.target), file = f.get('file');
      if (file.size > LIMITE_PDF_BYTE)
        return alert(`File troppo pesante (${Math.round(file.size/1024)} KB). Limite ${Math.round(LIMITE_PDF_BYTE/1024)} KB per restare nel piano gratuito: comprimi il PDF e riprova.`);
      await salvaRecord('documentazione', { titolo: f.get('titolo'), fileName: file.name,
        fileUrl: await leggiFileBase64(file), dataCaricamento: oggi(), caricatoDa: profilo.nome });
      modale.remove(); vai('documentazione');
    };
  };
}

// ---------- report mensile ----------
function formalizzaMotivazione(tipo, motivazione, note) {
  const base = String(note || motivazione || '').trim();
  const modelli = {
    'Pattugliamento': 'Servizio di pattugliamento del territorio di competenza, finalizzato alla vigilanza e alla prevenzione.',
    'Pattugliamento AIB': 'Servizio di pattugliamento antincendio boschivo sul territorio di competenza, con vigilanza dei punti sensibili.',
    'Turno in Caserma': 'Turno di presidio presso la sede operativa, con verifica di mezzi, attrezzature e prontezza operativa.',
    'Manutenzione Mezzi': 'Attività di manutenzione e verifica dell\'efficienza dei mezzi in dotazione al Nucleo.',
    'Manutenzione Sede': 'Attività di manutenzione e riordino della sede operativa.',
    'Assistenza alla Popolazione': 'Attività di assistenza e supporto alla popolazione sul territorio.',
    'Supporto alla Popolazione': 'Attività di assistenza e supporto alla popolazione sul territorio.',
    'Segreteria': 'Attività amministrativa e di segreteria a supporto del Nucleo.'
  };
  const apertura = modelli[tipo] || `Servizio operativo di ${String(tipo || 'attività').toLowerCase()} svolto dal personale del Nucleo.`;
  if (!base) return apertura;
  const dettaglio = base.charAt(0).toUpperCase() + base.slice(1);
  return `${apertura} Nel corso del servizio: ${dettaglio}${/[.!]$/.test(dettaglio) ? '' : '.'}`;
}
async function immagineDataUrl(percorso) {
  const res = await fetch(percorso);
  const blob = await res.blob();
  return leggiFileBase64(blob);
}
async function generaPdfReport(periodo, servizi, rifornimenti) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const filigrana = await immagineDataUrl('assets/logo-noe-grigio-report.jpg');
  const logo = await immagineDataUrl('assets/logo-noe-report.jpg');
  const [anno, mese] = periodo.split('-');
  const nomeMese = new Date(+anno, +mese - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  let y = 0, pagina = 0;
  const nuovaPagina = () => {
    if (pagina > 0) doc.addPage();
    pagina++;
    // Filigrana: logo B/N centrato, 20% opacità, dietro al testo
    doc.saveGraphicsState();
    doc.setGState(new doc.GState({ opacity: 0.20 }));
    const lw = 470, lh = lw * 592 / 683;
    doc.addImage(filigrana, 'JPEG', (W - lw) / 2, (H - lh) / 2, lw, lh);
    doc.restoreGraphicsState();
    doc.setTextColor(17, 17, 17);
    y = 56;
  };
  const centro = (testo, dimensione, grassetto = false) => {
    doc.setFont('times', grassetto ? 'bold' : 'normal'); doc.setFontSize(dimensione);
    doc.text(testo, W / 2, y, { align: 'center' }); y += dimensione + 8;
  };
  const sinistra = (testo, dimensione = 11, grassetto = false) => {
    doc.setFont('times', grassetto ? 'bold' : 'normal'); doc.setFontSize(dimensione);
    for (const riga of doc.splitTextToSize(testo, W - 112)) {
      if (y > H - 70) nuovaPagina();
      doc.text(riga, 56, y); y += dimensione + 5;
    }
  };
  nuovaPagina();
  doc.addImage(logo, 'JPEG', W / 2 - 45, y, 90, 78); y += 96;
  centro('NUCLEO OPERATIVO EMERGENZA RIETI', 16, true);
  centro('PROTEZIONE CIVILE — CODICE 210', 13, true);
  centro('Protezione Civile Regione Lazio', 11);
  centro(`Sede legale: ${SEDE_LEGALE_NOE} · C.F. ${CF_NOE}`, 10);
  y += 6; centro('REPORT MENSILE DI ATTIVITÀ', 15, true);
  centro(nomeMese.toUpperCase(), 13, true);
  doc.setDrawColor(11, 31, 58); doc.rect(56, y, W - 112, 52);
  doc.setFont('times', 'normal'); doc.setFontSize(11);
  doc.text(`Periodo di riferimento: ${mese}/${anno}`, 68, y + 20);
  doc.text(`Data di emissione: ${new Date().toLocaleDateString('it-IT')}`, 68, y + 38);
  doc.text('Reparto: N.O.E. Rieti — Codice 210', W / 2 + 30, y + 20);
  y += 78;
  const oreTot = orePerVolontario(servizi).reduce((t, v) => t + v.ore, 0);
  const kmTot = servizi.reduce((t, s) => t + (Number(s.kmPercorsi) || 0), 0);
  centro('1. RIEPILOGO ATTIVITÀ', 13, true);
  sinistra(`Servizi svolti: ${servizi.length}    Ore totali: ${fmtOre(oreTot)}    Chilometri totali: ${kmTot} km`);
  sinistra(`Personale impiegato: ${orePerVolontario(servizi).length} volontari`);
  y += 8; centro('2. SERVIZI SVOLTI', 13, true);
  servizi.forEach((s, i) => {
    if (y > H - 150) nuovaPagina();
    sinistra(`${i + 1}. ${s.data}  ${s.oraInizio || ''}–${s.oraFine || ''}  ${String(s.tipo || 'Servizio').toUpperCase()}  (${fmtOre(durataOre(s.oraInizio, s.oraFine))})`, 11, true);
    sinistra(`Mezzo: ${s.mezzo || 'Nessun mezzo'}${s.kmIniziali !== '' && s.kmIniziali != null ? ` · Km ${s.kmIniziali} → ${s.kmFinali} (${s.kmPercorsi} km)` : ''}`);
    sinistra(`Personale: ${s.operatori || ''}`);
    sinistra(`Motivazione: ${formalizzaMotivazione(s.tipo, s.motivazione, s.noteChiusura)}`);
    y += 4; centro('- - - - - - - - - - - - - - - - - - - - -', 10); y += 4;
  });
  if (y > H - 220) nuovaPagina();
  centro('3. PERSONALE IMPIEGATO', 13, true);
  for (const v of orePerVolontario(servizi))
    sinistra(`${v.nome}: ${v.servizi} servizi · ${fmtOre(v.ore)}`);
  y += 8; centro('4. MEZZI E CHILOMETRI', 13, true);
  const perMezzo = new Map();
  for (const s of servizi) if (s.mezzo) perMezzo.set(s.mezzo, (perMezzo.get(s.mezzo) || 0) + (Number(s.kmPercorsi) || 0));
  for (const [mezzo, km] of perMezzo) sinistra(`${mezzo}: ${km} km percorsi nel mese`);
  if (rifornimenti.length) {
    y += 8; centro('5. RIFORNIMENTI', 13, true);
    for (const r of rifornimenti)
      sinistra(`${r.data} ${r.ora || ''} · ${r.mezzo}: ${r.litri || '—'} litri · € ${r.importo || '—'}`);
  }
  if (y > H - 190) nuovaPagina();
  y += 26;
  const colW = (W - 112) / 3;
  doc.setFont('times', 'normal'); doc.setFontSize(11);
  doc.text('Il Responsabile App', 56 + colW / 2, y, { align: 'center' });
  doc.text('Il Presidente', 56 + colW * 2.5, y, { align: 'center' });
  y += 58;
  doc.line(66, y, 56 + colW - 10, y);
  doc.line(56 + colW * 2 + 10, y, W - 66, y);
  doc.rect(56 + colW + 14, y - 62, colW - 28, 72);
  doc.setFontSize(10); doc.text('TIMBRO', W / 2, y - 24, { align: 'center' });
  return doc;
}
async function vistaReport() {
  const report = [...await leggiSezione('report')]
    .sort((a, b) => String(b.periodo || '').localeCompare(String(a.periodo || '')));
  const ora = new Date();
  $('#contenuto').innerHTML = `<h2>Report</h2>
    ${isCreatore() ? `<div class="carta">
      <div class="riga">
        <label>Mese <select id="mese">${Array.from({length:12},(_,i) =>
          `<option value="${String(i+1).padStart(2,'0')}" ${i === ora.getMonth() ? 'selected' : ''}>${String(i+1).padStart(2,'0')}</option>`).join('')}</select></label>
        <label>Anno <input id="anno" type="number" value="${ora.getFullYear()}" style="width:110px"></label>
      </div>
      <div class="azioni">
        <button class="btn" id="genera">Genera e salva report</button>
        <button class="btn secondario" id="carica">Carica report</button>
      </div></div>` : '<p class="muted">Generazione e caricamento riservati al Creatore App.</p>'}
    <h3>Report archiviati (${report.length})</h3>
    <input class="ricerca" id="cerca-report" type="search" placeholder="Cerca report per mese, anno o titolo…">
    <div id="lista"></div>`;
  const disegnaReport = (filtro = '') => {
  const visibili = report.filter(r => JSON.stringify([r.titolo, r.periodo, r.mese, r.anno, r.fileName]).toLowerCase().includes(filtro.toLowerCase()));
  $('#lista').innerHTML = visibili.length ? visibili.map(r => `
    <article class="scheda"><h3>${esc(r.titolo || r.periodo)}</h3>
      <p class="muted">Periodo ${esc(r.periodo || '')} · ${esc(r.dataCaricamento || '')}</p>
      <div class="azioni">
        <button class="btn secondario piccolo" data-vedi="${r.id}">Vedi PDF</button>
        <button class="btn piccolo" data-scarica="${r.id}">Scarica PDF</button>
        ${isCreatore() ? `<button class="btn pericolo piccolo" data-elimina="${r.id}">Elimina</button>` : ''}
      </div></article>`).join('') : '<p class="muted">Nessun report archiviato.</p>';
  const pdfReportBlob = async r => {
    if (r.fileUrl?.startsWith('data:application/pdf')) {
      try {
        const { PDFDocument, rgb, StandardFonts } = await import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm');
        const pdf = await PDFDocument.load(r.fileUrl.split(',')[1], { ignoreEncryption: true });
        const img = await pdf.embedJpg(await (await fetch('assets/logo-noe-grigio-report.jpg')).arrayBuffer());
        const font = await pdf.embedFont(StandardFonts.Helvetica);
        for (const pagina of pdf.getPages()) {
          const { width, height } = pagina.getSize();
          const lw = Math.min(470, width * 0.8), lh = lw * 592 / 683;
          pagina.drawImage(img, { x: (width - lw) / 2, y: (height - lh) / 2, width: lw, height: lh, opacity: 0.20 });
          const intestazione = `N.O.E. Rieti 210 · Sede legale: ${SEDE_LEGALE_NOE} · C.F. ${CF_NOE}`;
          pagina.drawText(intestazione, { x: (width - font.widthOfTextAtSize(intestazione, 8)) / 2, y: 24, size: 8, font, color: rgb(0.25, 0.32, 0.45) });
        }
        return new Blob([await pdf.save()], { type: 'application/pdf' });
      } catch {
        const bin = atob(r.fileUrl.split(',')[1]); const arr = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
        return new Blob([arr], { type: 'application/pdf' });
      }
    }
    return null;
  };
  document.querySelectorAll('[data-vedi]').forEach(b => b.onclick = async () => {
    const r = report.find(x => x.id === b.dataset.vedi);
    const finestra = window.open('', '_blank');
    const blob = await pdfReportBlob(r);
    if (blob) {
      const url = URL.createObjectURL(blob);
      if (finestra) finestra.location = url; else location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } else if (r.fileUrl) {
      if (finestra) finestra.location = r.fileUrl; else location.href = r.fileUrl;
    } else if (finestra) finestra.close();
  });
  document.querySelectorAll('[data-scarica]').forEach(b => b.onclick = async () => {
    const r = report.find(x => x.id === b.dataset.scarica);
    const blob = await pdfReportBlob(r);
    if (blob) scaricaBlob(blob, r.fileName || `report-${r.periodo}.pdf`);
    else if (r.fileUrl) scaricaBase64(r.fileUrl, r.fileName || 'report.pdf');
  });
  document.querySelectorAll('[data-elimina]').forEach(b => b.onclick = async () => {
    const r = report.find(x => x.id === b.dataset.elimina);
    if (confirm(`Eliminare il report «${r.titolo || r.periodo}» (${r.periodo})? Andrà nel cestino.`)) {
      await eliminaRecord('report', r.id); vai('report');
    }
  });
  };
  disegnaReport();
  $('#cerca-report').oninput = e => disegnaReport(e.target.value);
  const genera = $('#genera');
  if (genera) genera.onclick = async () => {
    const periodo = `${$('#anno').value}-${$('#mese').value}`;
    const esistente = report.find(r => r.periodo === `${$('#mese').value}/${$('#anno').value}`);
    if (esistente && !confirm(`Il report ${$('#mese').value}/${$('#anno').value} esiste già. Sostituirlo con la nuova generazione?`)) return;
    const [storico, rifornimenti] = await Promise.all([leggiSezione('storico'), leggiSezione('rifornimenti')]);
    const servizi = storico.filter(s => String(s.data).startsWith(periodo))
      .sort((a, b) => String(a.data + a.oraInizio).localeCompare(String(b.data + b.oraInizio)));
    if (!servizi.length) return alert('Nessun servizio in questo mese.');
    const doc = await generaPdfReport(periodo, servizi,
      rifornimenti.filter(r => String(r.data).startsWith(periodo)));
    const blob = doc.output('blob');
    scaricaBlob(blob, `report-mensile-${$('#mese').value}-${$('#anno').value}.pdf`);
    if (blob.size <= LIMITE_PDF_BYTE) {
      const dati = { titolo: `Report ${$('#mese').value}/${$('#anno').value}`,
        periodo: `${$('#mese').value}/${$('#anno').value}`, mese: $('#mese').value, anno: $('#anno').value,
        categoria: 'Rapporto mensile', fileName: `report-mensile-${$('#mese').value}-${$('#anno').value}.pdf`,
        fileUrl: await leggiFileBase64(blob), dataCaricamento: oggi() };
      await salvaRecord('report', dati, esistente?.id || null);
      vai('report');
    } else alert('Report scaricato, ma troppo pesante per essere archiviato nel piano gratuito: caricalo in versione compressa.');
  };
  const carica = $('#carica');
  if (carica) carica.onclick = () => {
    const modale = apriModale('Carica report', `
      <form id="form-report">
        <label>Titolo <input name="titolo" required></label>
        <label>Mese (MM) <input name="mese" maxlength="2" required></label>
        <label>Anno (AAAA) <input name="anno" maxlength="4" required></label>
        <label>File PDF (max ${Math.round(LIMITE_PDF_BYTE/1024)} KB)
          <input type="file" name="file" accept="application/pdf" required></label>
        <button class="btn" type="submit">Carica report</button>
      </form>`);
    modale.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(e.target), file = f.get('file');
      if (file.size > LIMITE_PDF_BYTE) return alert('PDF troppo pesante per il piano gratuito: comprimilo e riprova.');
      await salvaRecord('report', { titolo: f.get('titolo'), mese: f.get('mese'), anno: f.get('anno'),
        periodo: `${f.get('mese')}/${f.get('anno')}`, categoria: 'Rapporto mensile',
        fileName: file.name, fileUrl: await leggiFileBase64(file), dataCaricamento: oggi() });
      modale.remove(); vai('report');
    };
  };
}

// ---------- gestione accessi (solo Creatore App) ----------
async function vistaGestioneAccessi() {
  if (!isCreatore()) { $('#contenuto').innerHTML = '<p>Sezione riservata al Creatore App.</p>'; return; }
  let attesa = [], volontari = await leggiSezione('volontari');
  if (!DEMO) {
    const snap = await fs.getDocs(fs.collection(db, 'registrazioniInAttesa'));
    attesa = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => r.stato === 'in attesa');
  }
  $('#contenuto').innerHTML = `<h2>Gestione accessi</h2>
    <h3>Registrazioni in attesa di approvazione (${attesa.length})</h3>
    ${attesa.map(r => `<article class="scheda">
      ${r.foto ? `<img class="foto" style="max-width:120px" src="${r.foto}" alt="Foto ${esc(r.nome)}">` : ''}
      <h3>${esc(r.nome)}</h3><p class="muted">${esc(mascheraEmail(r.email))} · ${esc(r.telefono || '')}</p>
      <label>Ruolo <select id="ruolo-${r.id}">${RUOLI.map(x =>
        `<option ${x === 'VOLONTARIO' ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <div class="azioni">
        <button class="btn piccolo" data-approva="${r.id}">Approva</button>
        <button class="btn pericolo piccolo" data-rifiuta="${r.id}">Rifiuta</button>
      </div></article>`).join('') || '<p class="muted">Nessuna registrazione in attesa.</p>'}
    <h3>Volontari registrati</h3>
    ${volontari.map(v => `<article class="scheda"><h3>${esc(v.nome)}</h3>
      <p class="muted">${esc(v.ruolo || '')} · ${esc(mascheraEmail(v.email))}</p>
      <div class="azioni"><button class="btn secondario piccolo" data-reset="${esc(v.email || '')}">Reimposta password</button></div>
      </article>`).join('')}
    <p class="muted">Le password non sono visibili a nessuno, nemmeno al Creatore App:
    «Reimposta password» invia al volontario il link per sceglierne una nuova.</p>`;
  document.querySelectorAll('[data-approva]').forEach(b => b.onclick = async () => {
    const r = attesa.find(x => x.id === b.dataset.approva);
    const ruoloScelto = document.getElementById(`ruolo-${r.id}`).value;
    await fs.setDoc(fs.doc(db, 'users', r.id),
      { nome: r.nome, email: r.email, ruolo: ruoloScelto, approvato: true });
    await salvaRecord('volontari', { nome: r.nome, email: r.email, telefono: r.telefono || '',
      codiceFiscale: r.codiceFiscale || '', foto: r.foto || '', ruolo: ruoloScelto,
      stato: 'Attivo', uid: r.id, note: '' });
    // Collega eventuali servizi storici in attesa di registrazione
    const storico = await leggiSezione('storico', true);
    for (const s of storico) {
      const pendenti = parseDettaglio(s.operatoriInAttesaRegistrazione);
      const mio = pendenti.find(p => p.email?.toLowerCase() === r.email.toLowerCase() ||
        p.nome?.toLowerCase() === r.nome.toLowerCase());
      if (!mio) continue;
      const dettaglio = [...parseDettaglio(s.operatoriDettaglio),
        { nome: r.nome, ruoloOperativo: mio.ruoloOperativo, mansioniSpuntate: true }];
      const { id, ...dati } = s;
      await salvaRecord('storico', { ...dati,
        operatoriDettaglio: JSON.stringify(dettaglio),
        operatori: dettaglio.map(d => `${d.nome} (${d.ruoloOperativo})`).join(', '),
        operatoriInAttesaRegistrazione: JSON.stringify(pendenti.filter(p => p !== mio)),
        noteChiusura: String(s.noteChiusura || '').replace(/Operatore non ancora registrato:[^\n]*\n?/g, '').trim()
      }, id);
    }
    await fs.updateDoc(fs.doc(db, 'registrazioniInAttesa', r.id), { stato: 'approvata' });
    vai('gestione-accessi');
  });
  document.querySelectorAll('[data-rifiuta]').forEach(b => b.onclick = async () => {
    if (confirm('Rifiutare questa registrazione?')) {
      await fs.updateDoc(fs.doc(db, 'registrazioniInAttesa', b.dataset.rifiuta), { stato: 'rifiutata' });
      vai('gestione-accessi');
    }
  });
  document.querySelectorAll('[data-reset]').forEach(b => b.onclick = async () => {
    if (!b.dataset.reset) return alert('Email mancante per questo volontario.');
    if (DEMO) return avvisoDemo();
    await fbAuth.sendPasswordResetEmail(auth, b.dataset.reset);
    alert('Link di reimpostazione inviato al volontario.');
  });
}
// Conferma con codice 210 per le operazioni delicate
function confermaCodice210(azione) {
  if (DEMO) return Promise.resolve(true);
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `<form method="dialog" style="min-width:min(320px,85vw)">
      <h3>Conferma con codice</h3>
      <p>Per ${esc(azione)} inserisci il codice di 3 numeri.</p>
      <label>Codice <input type="password" id="codice-conferma" required maxlength="3" inputmode="numeric" pattern="[0-9]{3}" autocomplete="off"></label>
      <div class="errore" id="errore-codice" hidden></div>
      <div class="azioni">
        <button class="btn secondario" type="button" id="codice-annulla">Annulla</button>
        <button class="btn" type="submit">Conferma</button>
      </div></form>`;
    document.body.appendChild(dlg);
    const chiudi = valore => { dlg.close(); dlg.remove(); resolve(valore); };
    dlg.querySelector('#codice-annulla').onclick = () => chiudi(false);
    dlg.addEventListener('cancel', e => { e.preventDefault(); chiudi(false); });
    dlg.querySelector('form').onsubmit = e => {
      e.preventDefault();
      if (dlg.querySelector('#codice-conferma').value === '210') return chiudi(true);
      const errore = dlg.querySelector('#errore-codice');
      errore.hidden = false;
      errore.textContent = 'Codice non corretto. Riprova.';
    };
    dlg.showModal();
    dlg.querySelector('#codice-conferma').focus();
  });
}
// ---------- dati e backup / cestino ----------
async function vistaDati() {
  const sezioni = Object.keys(COLLEZIONI);
  const conteggi = {};
  for (const s of sezioni) conteggi[s] = (await leggiSezione(s)).length;
  let cestino = [];
  if (!DEMO && isManager()) {
    for (const s of sezioni) {
      const snap = await fs.getDocs(fs.query(fs.collection(db, COLLEZIONI[s]),
        fs.where('eliminato', '==', true), fs.limit(50)));
      cestino.push(...snap.docs.map(d => ({ sezione: s, id: d.id, ...d.data() })));
    }
  }
  $('#contenuto').innerHTML = `<h2>Dati e backup</h2>
    <div class="carta"><table>${sezioni.map(s =>
      `<tr><td>${s}</td><td><strong>${conteggi[s]}</strong></td></tr>`).join('')}
      <tr><td><strong>Totale</strong></td><td><strong>${Object.values(conteggi).reduce((a,b)=>a+b,0)}</strong></td></tr>
    </table>
    <div class="azioni"><button class="btn" id="esporta">Scarica backup JSON</button>
    ${isCreatore() ? '<button class="btn secondario" id="importa">Ricarica backup JSON</button><input type="file" id="file-backup" accept=".json,application/json" hidden><button class="btn secondario" id="chi-apre">Chi apre l\'app</button>' : ''}</div>
    <div id="esito-backup"></div>
    <div id="pannello-accessi"></div>
    <p class="muted">Il backup contiene dati personali: conservalo in un luogo sicuro, non condividerlo. La ricarica aggiunge o aggiorna i record del file, senza cancellare quelli già presenti nell'app.</p></div>
    <h3>Cestino (${cestino.length})</h3>
    ${isCreatore() && cestino.length ? '<div class="azioni"><button class="btn pericolo" id="svuota-cestino">Svuota cestino</button></div>' : ''}
    ${cestino.map(r => `<article class="scheda"><h3>${esc(r.titolo || r.nome || r.tipo || r.id)}</h3>
      <p class="muted">${esc(r.sezione)} · eliminato ${esc(r.eliminatoIl || '')} da ${esc(r.eliminatoDa || '')}</p>
      <div class="azioni"><button class="btn secondario piccolo" data-ripristina="${r.sezione}|${r.id}">Ripristina</button>
      ${isCreatore() ? `<button class="btn pericolo piccolo" data-elimina-definitivo="${r.sezione}|${r.id}" data-nome="${esc(r.titolo || r.nome || r.tipo || r.id)}">Elimina definitivamente</button>` : ''}</div>
      </article>`).join('') || '<p class="muted">Cestino vuoto.</p>'}`;
  $('#esporta').onclick = async () => {
    const backup = {};
    for (const s of sezioni) backup[s] = await leggiSezione(s, true);
    scaricaBlob(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }),
      `backup-noe-rieti-${oggi()}.json`);
  };
  const btnImporta = $('#importa');
  if (btnImporta) {
    const inputFile = $('#file-backup');
    btnImporta.onclick = () => inputFile.click();
    inputFile.onchange = async () => {
      const file = inputFile.files[0];
      inputFile.value = '';
      if (!file) return;
      const esito = $('#esito-backup');
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error('File troppo grande (massimo 20 MB).');
        const backup = JSON.parse(await file.text());
        if (!backup || typeof backup !== 'object' || Array.isArray(backup)) throw new Error('File backup non valido.');
        const valide = sezioni.filter(s => Array.isArray(backup[s]));
        const ignorate = Object.keys(backup).filter(s => !sezioni.includes(s));
        if (!valide.length) throw new Error('Nel file non ci sono sezioni riconosciute dell\'app.');
        const totale = valide.reduce((n, s) => n + backup[s].length, 0);
        const dettaglio = valide.map(s => `${s}: ${backup[s].length}`).join('\n');
        if (!confirm(`Ricaricare questo backup?\n\n${dettaglio}\n\nTotale: ${totale} record.\nI record già presenti verranno aggiornati, quelli nuovi aggiunti. Nessun record verrà cancellato.`)) return;
        if (!await confermaCodice210('ricaricare il backup')) return;
        if (DEMO) return avvisoDemo();
        btnImporta.disabled = true;
        let scritti = 0;
        for (const s of valide) {
          for (const record of backup[s]) {
            if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
            const { id, ...dati } = record;
            const payload = { ...dati, aggiornatoIl: new Date().toISOString(), aggiornatoDa: profilo?.nome || '' };
            if (typeof id === 'string' && id && !id.includes('/')) {
              await fs.setDoc(fs.doc(db, COLLEZIONI[s], id), payload, { merge: true });
            } else {
              await fs.addDoc(fs.collection(db, COLLEZIONI[s]), payload);
            }
            scritti++;
            esito.innerHTML = `<p class="muted">Ricarica in corso: ${scritti} di ${totale} record…</p>`;
          }
          cache.delete(s);
        }
        esito.innerHTML = `<p><strong>Backup ricaricato: ${scritti} record.</strong>${ignorate.length ? ` Sezioni ignorate: ${esc(ignorate.join(', '))}.` : ''}</p>`;
        alert(`Backup ricaricato correttamente: ${scritti} record.`);
        vai('dati');
      } catch (err) {
        esito.innerHTML = `<p class="errore">Ricarica non riuscita: ${esc(err.message || err)}</p>`;
      } finally {
        btnImporta.disabled = false;
      }
    };
  }
  const btnChiApre = $('#chi-apre');
  if (btnChiApre) btnChiApre.onclick = async () => {
    const pannello = $('#pannello-accessi');
    pannello.innerHTML = '<p class="muted">Caricamento aperture…</p>';
    try {
      const snap = await fs.getDocs(fs.query(fs.collection(db, 'accessiApp'), fs.orderBy('quando', 'desc'), fs.limit(1000)));
      const accessi = snap.docs.map(d => d.data());
      const anonimi = accessi.filter(a => a.tipo === 'anonimo');
      const registrati = accessi.filter(a => a.tipo === 'registrato');
      const inAttesa = accessi.filter(a => a.tipo === 'in-attesa');
      const perPersona = new Map();
      for (const a of registrati) {
        const chiave = a.email || a.nome || a.uid;
        const cur = perPersona.get(chiave) || { nome: a.nome || a.email, ruolo: a.ruolo, volte: 0, ultimo: a.quando };
        cur.volte++; if (a.quando > cur.ultimo) cur.ultimo = a.quando;
        perPersona.set(chiave, cur);
      }
      const persone = [...perPersona.values()].sort((a, b) => b.ultimo.localeCompare(a.ultimo));
      const fmtData = iso => { try { return new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso || ''; } };
      pannello.innerHTML = `<h3>Chi apre l'app</h3>
        <p>Aperture totali registrate: <strong>${accessi.length}</strong> ·
        da iscritti: <strong>${registrati.length}</strong> (${persone.length} persone) ·
        aperture da utenti allora in attesa: <strong>${inAttesa.length}</strong> ·
        senza accesso (non iscritti o non loggati): <strong>${anonimi.length}</strong></p>
        <p class="muted">Chi apre senza fare l'accesso resta anonimo: si conta l'apertura ma non si sa chi è. Il conteggio parte da quando questa funzione è stata aggiunta.</p>
        ${persone.length ? `<h4>Iscritti che hanno aperto l'app</h4>${persone.map(x => `<article class="scheda"><h3>${esc(x.nome)}</h3><p class="muted">${esc(x.ruolo || '')} · ${x.volte} aperture · ultimo accesso ${esc(fmtData(x.ultimo))}</p></article>`).join('')}` : "<p class=\"muted\">Nessun iscritto ha ancora aperto l'app da quando il conteggio è attivo.</p>"}
        ${accessi.length ? `<h4>Ultime aperture</h4>${accessi.slice(0, 50).map(a => `<p class="muted">${esc(fmtData(a.quando))} · ${a.tipo === 'registrato' ? esc(a.nome || a.email) + ' (' + esc(a.ruolo || '') + ')' : a.tipo === 'in-attesa' ? 'apertura da utente allora in attesa' : 'senza accesso'} · ${esc(a.dispositivo || '')}</p>`).join('')}` : ''}`;
    } catch (err) {
      pannello.innerHTML = `<p class="errore">Non riesco a leggere le aperture: ${esc(err.message || err)}</p>`;
    }
  };
  document.querySelectorAll('[data-ripristina]').forEach(b => b.onclick = async () => {
    const [s, id] = b.dataset.ripristina.split('|');
    await fs.updateDoc(fs.doc(db, COLLEZIONI[s], id), { eliminato: false });
    cache.delete(s); vai('dati');
  });
  document.querySelectorAll('[data-elimina-definitivo]').forEach(b => b.onclick = async () => {
    const [s, id] = b.dataset.eliminaDefinitivo.split('|');
    if (!confirm(`Eliminare definitivamente "${b.dataset.nome}" dal cestino?\n\nNon si potrà più ripristinare.`)) return;
    if (!await confermaCodice210('eliminare definitivamente questo elemento')) return;
    if (DEMO) return avvisoDemo();
    b.disabled = true;
    try {
      await fs.deleteDoc(fs.doc(db, COLLEZIONI[s], id));
      cache.delete(s); vai('dati');
    } catch (err) {
      alert(`Eliminazione non riuscita: ${err.message || err}`);
      b.disabled = false;
    }
  });
  const btnSvuota = $('#svuota-cestino');
  if (btnSvuota) btnSvuota.onclick = async () => {
    if (!confirm(`Svuotare tutto il cestino?\n\nVerranno eliminati definitivamente ${cestino.length} elementi. Non si potranno più ripristinare.`)) return;
    if (!await confermaCodice210('svuotare il cestino')) return;
    if (DEMO) return avvisoDemo();
    btnSvuota.disabled = true;
    try {
      for (const r of cestino) {
        await fs.deleteDoc(fs.doc(db, COLLEZIONI[r.sezione], r.id));
        cache.delete(r.sezione);
      }
      alert(`Cestino svuotato: ${cestino.length} elementi eliminati definitivamente.`);
      vai('dati');
    } catch (err) {
      alert(`Svuotamento non riuscito: ${err.message || err}`);
      btnSvuota.disabled = false;
    }
  };
}
avvia().catch(err => {
  appEl.innerHTML = `<div class="login-wrap"><div class="errore">Avvio non riuscito: ${esc(err.message || err)}</div></div>`;
});
