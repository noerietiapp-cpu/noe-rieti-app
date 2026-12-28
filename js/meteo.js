/* Sezione Meteo Provincia di Rieti - N.O.E. Rieti 210
   Dati: Open-Meteo (gratuito, senza chiave). Stemmi comunali: Wikimedia Commons. */
(function () {
  'use strict';
  var COMUNI = [
    { nome: 'Rieti', zona: 'Capoluogo', lat: 42.4025, lon: 12.8627, stemma: 'Rieti-Stemma.svg' },
    { nome: 'Borgorose', zona: 'Cicolano', lat: 42.2108, lon: 13.1181, stemma: 'Borgorose-Stemma.svg' },
    { nome: 'Amatrice', zona: 'Alta valle del Tronto', lat: 42.6286, lon: 13.2895, stemma: 'Amatrice-Stemma.svg' },
    { nome: 'Leonessa', zona: 'Altopiano leonessano', lat: 42.56855, lon: 12.95996, stemma: 'Leonessa shield.png' },
    { nome: 'Poggio Mirteto', zona: 'Bassa Sabina', lat: 42.2667, lon: 12.6847, stemma: 'Poggio Mirteto-Stemma.svg' }
  ];
  var selezionato = 0, dati = null, aggiornatoAlle = null, timer = null;

  function stemmaUrl(c) { return 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(c.stemma) + '?width=160'; }
  function stemmaPagina(c) { return 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(c.stemma); }
  function condizione(code) {
    var m = {0:['Sereno','☀️'],1:['Prevalentemente sereno','🌤️'],2:['Parzialmente nuvoloso','⛅'],3:['Coperto','☁️'],45:['Nebbia','🌫️'],48:['Nebbia con brina','🌫️'],51:['Pioviggine leggera','🌦️'],53:['Pioviggine','🌦️'],55:['Pioviggine intensa','🌧️'],56:['Pioviggine gelata','🌧️'],57:['Pioviggine gelata','🌧️'],61:['Pioggia leggera','🌧️'],63:['Pioggia','🌧️'],65:['Pioggia forte','🌧️'],66:['Pioggia gelata','🌧️'],67:['Pioggia gelata forte','🌧️'],71:['Neve leggera','🌨️'],73:['Neve','❄️'],75:['Neve forte','❄️'],77:['Granuli di neve','🌨️'],80:['Rovesci leggeri','🌦️'],81:['Rovesci','🌧️'],82:['Rovesci violenti','⛈️'],85:['Rovesci di neve','🌨️'],86:['Rovesci di neve forti','❄️'],95:['Temporale','⛈️'],96:['Temporale con grandine','⛈️'],99:['Temporale con grandine forte','⛈️']};
    return m[code] || ['Condizioni variabili','🌦️'];
  }
  function direzione(gradi) { return ['N','NE','E','SE','S','SO','O','NO'][Math.round(((gradi % 360) / 45)) % 8]; }
  function num(v, dec) { return (v === null || v === undefined || isNaN(v)) ? '—' : Number(v).toFixed(dec || 0).replace('.', ','); }

  function stile() {
    if (document.getElementById('meteo-stile')) return;
    var s = document.createElement('style'); s.id = 'meteo-stile';
    s.textContent = [
      '.meteo{max-width:1100px;margin:0 auto;padding:14px;color:#0b2a4a;font-family:inherit}',
      '.meteo-testata{background:linear-gradient(135deg,#042c5c,#0b63b6);border-bottom:6px solid #EDFF00;border-radius:18px;color:#fff;padding:18px;box-shadow:0 8px 24px rgba(4,44,92,.25)}',
      '.meteo-loghi{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px}',
      '.meteo-loghi span{background:#fff;border-radius:12px;padding:6px 10px;display:flex;align-items:center;min-height:56px}',
      '.meteo-loghi img{height:46px;max-width:150px;object-fit:contain}',
      '.meteo h1{margin:0;font-size:clamp(24px,5vw,38px);line-height:1.1}',
      '.meteo h1 em{color:#EDFF00;font-style:normal}',
      '.meteo-sotto{opacity:.92;margin:8px 0 14px}',
      '.meteo-azioni{display:flex;gap:10px;flex-wrap:wrap;align-items:center}',
      '.meteo-aggiorna{background:#EDFF00;color:#042c5c;border:0;border-radius:999px;padding:11px 20px;font-weight:800;cursor:pointer;font-size:16px}',
      '.meteo-aggiorna:disabled{opacity:.6}',
      '.meteo-quando{font-size:14px;opacity:.95}',
      '.meteo-allerta{background:#fffbe6;border:2px solid #EDFF00;border-left:10px solid #e6b800;border-radius:14px;padding:14px 16px;margin:16px 0;line-height:1.45}',
      '.meteo-allerta a{color:#0b63b6;font-weight:800}',
      '.meteo-comuni{display:flex;gap:10px;overflow-x:auto;padding:4px 2px 12px;-webkit-overflow-scrolling:touch}',
      '.meteo-chip{flex:0 0 auto;display:flex;align-items:center;gap:9px;background:#fff;border:2px solid #cfe3f5;border-radius:999px;padding:7px 16px 7px 9px;font-weight:800;color:#0b2a4a;cursor:pointer;font-size:15px}',
      '.meteo-chip img{height:34px;width:30px;object-fit:contain}',
      '.meteo-chip.attivo{background:#0b63b6;border-color:#EDFF00;color:#fff;box-shadow:0 0 0 2px #EDFF00 inset}',
      '.meteo-griglia{display:grid;grid-template-columns:repeat(auto-fit,minmax(158px,1fr));gap:12px;margin:6px 0 18px}',
      '.meteo-carta{background:#fff;border:1px solid #d7e7f5;border-top:5px solid #0b63b6;border-radius:16px;padding:14px;text-align:left;cursor:pointer;color:#0b2a4a;box-shadow:0 3px 12px rgba(4,44,92,.08)}',
      '.meteo-carta.attiva{border-color:#EDFF00;box-shadow:0 0 0 3px #EDFF00}',
      '.meteo-carta .nome{display:flex;align-items:center;gap:9px;font-weight:900;font-size:17px}',
      '.meteo-carta .nome img{height:42px;width:36px;object-fit:contain}',
      '.meteo-carta .zona{color:#5a7186;font-size:13px;margin:2px 0 8px}',
      '.meteo-carta .temp{font-size:34px;font-weight:900;color:#0b63b6}',
      '.meteo-dettaglio{background:#fff;border:1px solid #d7e7f5;border-radius:18px;padding:18px;box-shadow:0 3px 14px rgba(4,44,92,.08)}',
      '.meteo-dettaglio h2{display:flex;align-items:center;gap:12px;margin:0 0 4px;font-size:clamp(22px,4vw,30px)}',
      '.meteo-dettaglio h2 img{height:58px;width:50px;object-fit:contain}',
      '.meteo-grande{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin:10px 0}',
      '.meteo-grande .icona{font-size:64px;line-height:1}',
      '.meteo-grande .temp{font-size:64px;font-weight:900;color:#0b63b6;line-height:1}',
      '.meteo-stat{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px;margin:14px 0}',
      '.meteo-stat div{background:#eef6fd;border-radius:13px;padding:11px}',
      '.meteo-stat small{display:block;color:#5a7186;font-weight:700;text-transform:uppercase;letter-spacing:.04em}',
      '.meteo-stat strong{font-size:20px}',
      '.meteo h3{color:#042c5c;margin:20px 0 10px}',
      '.meteo-ore{display:flex;gap:10px;overflow-x:auto;padding-bottom:8px;-webkit-overflow-scrolling:touch}',
      '.meteo-ora{flex:0 0 92px;background:#042c5c;color:#fff;border-radius:14px;padding:11px;text-align:center}',
      '.meteo-ora .icona{font-size:28px}.meteo-ora strong{font-size:19px;color:#EDFF00}',
      '.meteo-giorni{display:grid;gap:8px}',
      '.meteo-giorno{display:grid;grid-template-columns:1.3fr .5fr 1fr .9fr;gap:8px;align-items:center;background:#f4f9fe;border-radius:12px;padding:11px 13px}',
      '.meteo-fonte{color:#5a7186;font-size:13.5px;line-height:1.55;margin-top:18px}',
      '.meteo-fonte a{color:#0b63b6}',
      '.meteo-errore{background:#fdecec;border:1px solid #f2b8b8;border-radius:14px;padding:16px}',
      '@media(max-width:560px){.meteo{padding:10px}.meteo-giorno{grid-template-columns:1.2fr .45fr 1fr}.meteo-giorno .pioggia{display:none}.meteo-grande .temp{font-size:52px}.meteo-loghi img{height:38px}}'
    ].join('');
    document.head.appendChild(s);
  }

  function intestazione(stato) {
    return '<section class="meteo"><div class="meteo-testata">' +
      '<div class="meteo-loghi"><span><img src="assets/logo-noe.png" alt="Logo N.O.E. Rieti"></span>' +
      '<span><img src="assets/logo-pc-lazio.png" alt="Logo Protezione Civile"></span>' +
      '<span><img src="assets/logo-regione-lazio.png" alt="Logo Regione Lazio"></span></div>' +
      '<h1>🌦️ Meteo <em>Provincia di Rieti</em></h1>' +
      '<p class="meteo-sotto">Previsioni aggiornate automaticamente per i comuni della provincia, a supporto delle attività N.O.E. Rieti 210.</p>' +
      '<div class="meteo-azioni"><button type="button" class="meteo-aggiorna" id="meteo-aggiorna">↻ Aggiorna</button>' +
      '<span class="meteo-quando" id="meteo-quando">' + stato + '</span></div></div>' +
      '<div class="meteo-allerta"><strong>⚠️ Allerta meteo ufficiale:</strong> questa pagina mostra previsioni, <strong>non</strong> è un bollettino di allerta. ' +
      'Prima di attività operative verifica sempre il bollettino ufficiale: ' +
      '<a href="https://www.regione.lazio.it/protezione-civile/centro-funzionale-regionale/bollettini-allertamenti" target="_blank" rel="noopener">Centro Funzionale Regionale – Protezione Civile Regione Lazio ↗</a></div>';
  }

  function crediti() {
    var links = COMUNI.map(function (c) { return '<a href="' + stemmaPagina(c) + '" target="_blank" rel="noopener">' + c.nome + '</a>'; }).join(' · ');
    return '<p class="meteo-fonte">Fonte dati meteo: <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (servizio gratuito, aggiornamento automatico ogni 30 minuti quando la sezione è aperta).<br>' +
      'Stemmi comunali accanto ai nomi: immagini da <a href="https://commons.wikimedia.org" target="_blank" rel="noopener">Wikimedia Commons</a> — ' + links + '.</p></section>';
  }

  function disegna() {
    var box = document.getElementById('contenuto') || document.querySelector('main');
    if (!box) return;
    stile();
    var quando = aggiornatoAlle ? 'Ultimo aggiornamento: ' + aggiornatoAlle : 'Caricamento dati in corso…';
    if (!dati) { box.innerHTML = intestazione(quando) + '<p>⏳ Caricamento delle previsioni da Open-Meteo…</p>' + crediti(); collega(); return; }
    var html = intestazione(quando);
    html += '<div class="meteo-comuni" role="tablist" aria-label="Scegli il comune">' + COMUNI.map(function (c, i) {
      return '<button type="button" class="meteo-chip' + (i === selezionato ? ' attivo' : '') + '" data-comune="' + i + '"><img src="' + stemmaUrl(c) + '" alt="Stemma di ' + c.nome + '">' + c.nome + '</button>';
    }).join('') + '</div>';
    html += '<div class="meteo-griglia">' + COMUNI.map(function (c, i) {
      var d = dati[i], cond = condizione(d.current.weather_code);
      return '<button type="button" class="meteo-carta' + (i === selezionato ? ' attiva' : '') + '" data-comune="' + i + '">' +
        '<span class="nome"><img src="' + stemmaUrl(c) + '" alt="Stemma di ' + c.nome + '">' + c.nome + '</span>' +
        '<div class="zona">' + c.zona + '</div><div class="temp">' + cond[1] + ' ' + num(d.current.temperature_2m) + '°C</div>' +
        '<div>' + cond[0] + '</div><div>Max ' + num(d.daily.temperature_2m_max[0]) + '° · Min ' + num(d.daily.temperature_2m_min[0]) + '°</div></button>';
    }).join('') + '</div>';
    var c = COMUNI[selezionato], d = dati[selezionato], cur = d.current, cond = condizione(cur.weather_code);
    var probOggi = d.daily.precipitation_probability_max ? d.daily.precipitation_probability_max[0] : null;
    html += '<div class="meteo-dettaglio"><h2><img src="' + stemmaUrl(c) + '" alt="Stemma di ' + c.nome + '"> ' + c.nome + ' <small style="color:#5a7186;font-size:15px">' + c.zona + '</small></h2>' +
      '<div class="meteo-grande"><span class="icona">' + cond[1] + '</span><span class="temp">' + num(cur.temperature_2m, 1) + '°C</span>' +
      '<span><strong style="font-size:20px">' + cond[0] + '</strong><br>Percepita ' + num(cur.apparent_temperature, 1) + '°C<br>Max ' + num(d.daily.temperature_2m_max[0], 1) + '° · Min ' + num(d.daily.temperature_2m_min[0], 1) + '°</span></div>' +
      '<div class="meteo-stat">' +
      '<div><small>🌧️ Pioggia</small><strong>' + num(cur.precipitation, 1) + ' mm</strong><br>Prob. oggi ' + num(probOggi) + '%</div>' +
      '<div><small>💨 Vento</small><strong>' + num(cur.wind_speed_10m) + ' km/h</strong><br>da ' + direzione(cur.wind_direction_10m) + '</div>' +
      '<div><small>💧 Umidità</small><strong>' + num(cur.relative_humidity_2m) + '%</strong></div>' +
      '<div><small>🧭 Pressione</small><strong>' + num(cur.pressure_msl) + ' hPa</strong></div></div>';
    var idx = d.hourly.time.findIndex(function (t) { return t >= cur.time; });
    if (idx < 0) idx = 0;
    html += '<h3>Prossime ore</h3><div class="meteo-ore">';
    for (var k = idx; k < Math.min(idx + 8, d.hourly.time.length); k++) {
      var hc = condizione(d.hourly.weather_code[k]);
      html += '<div class="meteo-ora"><div>' + d.hourly.time[k].slice(11, 16) + '</div><div class="icona">' + hc[1] + '</div><strong>' + num(d.hourly.temperature_2m[k]) + '°C</strong><div>💧 ' + num(d.hourly.precipitation_probability[k]) + '%</div></div>';
    }
    html += '</div><h3>Prossimi 5 giorni</h3><div class="meteo-giorni">';
    for (var g = 0; g < d.daily.time.length; g++) {
      var gc = condizione(d.daily.weather_code[g]);
      var giorno = new Date(d.daily.time[g] + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
      html += '<div class="meteo-giorno"><span style="text-transform:capitalize"><strong>' + giorno + '</strong></span><span style="font-size:24px">' + gc[1] + '</span>' +
        '<span>' + gc[0] + '<br>Max <strong>' + num(d.daily.temperature_2m_max[g]) + '°</strong> · Min <strong>' + num(d.daily.temperature_2m_min[g]) + '°</strong></span>' +
        '<span class="pioggia">🌧️ ' + num(d.daily.precipitation_sum[g], 1) + ' mm<br>Prob. ' + num(d.daily.precipitation_probability_max[g]) + '%</span></div>';
    }
    html += '</div></div>' + crediti();
    box.innerHTML = html;
    collega();
  }

  function collega() {
    var b = document.getElementById('meteo-aggiorna');
    if (b) b.addEventListener('click', function () { carica(true); });
    document.querySelectorAll('[data-comune]').forEach(function (el) {
      el.addEventListener('click', function () { selezionato = Number(el.getAttribute('data-comune')); disegna(); });
    });
  }

  function carica(manuale) {
    var b = document.getElementById('meteo-aggiorna');
    if (b) { b.disabled = true; b.textContent = '↻ Aggiornamento…'; }
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + COMUNI.map(function (c) { return c.lat; }).join(',') +
      '&longitude=' + COMUNI.map(function (c) { return c.lon; }).join(',') +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,pressure_msl,wind_speed_10m,wind_direction_10m' +
      '&hourly=temperature_2m,precipitation_probability,weather_code' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max' +
      '&timezone=Europe%2FRome&forecast_days=5';
    fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (json) {
      dati = Array.isArray(json) ? json : [json];
      aggiornatoAlle = new Date().toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      if (document.querySelector('.meteo')) disegna();
    }).catch(function () {
      var box = document.getElementById('contenuto') || document.querySelector('main');
      if (box && document.querySelector('.meteo')) {
        box.innerHTML = intestazione('Aggiornamento non riuscito') +
          '<div class="meteo-errore"><strong>⚠️ Dati meteo momentaneamente non disponibili.</strong><br>Controlla la connessione e premi «Aggiorna». Per le allerte resta valido il bollettino ufficiale qui sopra.</div>' + crediti();
        collega();
      }
    });
  }

  function apri() {
    document.querySelectorAll('.meteo-nav').forEach(function (n) { n.classList.add('attivo', 'active'); });
    disegna();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    carica(false);
    if (timer) clearInterval(timer);
    timer = setInterval(function () { if (document.querySelector('.meteo')) carica(false); }, 30 * 60 * 1000);
  }

  function aggiungiVoceMenu() {
    if (Array.prototype.some.call(document.querySelectorAll('.meteo-nav'), function (n) { return n.offsetParent !== null; })) return;
    var pulsanti = Array.prototype.slice.call(document.querySelectorAll('nav button, aside button, .menu button, [class*=sidebar] button, [class*=navigazione] button')).filter(function (p) { return p.offsetParent !== null; });
    var riferimento = pulsanti.filter(function (p) { return /inizio/i.test(p.textContent); })[0] ||
      pulsanti.filter(function (p) { return /rubrica/i.test(p.textContent); })[0] || pulsanti[0];
    if (!riferimento) return;
    var voce = riferimento.cloneNode(true);
    voce.removeAttribute('id');
    voce.classList.remove('attivo', 'active', 'selezionato');
    voce.classList.add('meteo-nav');
    voce.innerHTML = '🌦️ <span>Meteo</span>';
    voce.title = 'Meteo Provincia di Rieti';
    voce.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); apri(); });
    var contenitore = riferimento.parentElement && riferimento.parentElement.tagName === 'LI' ? riferimento.parentElement : riferimento;
    var nodo = contenitore.tagName === 'LI' ? (function () { var li = document.createElement('li'); li.appendChild(voce); return li; })() : voce;
    contenitore.parentNode.insertBefore(nodo, contenitore.nextSibling);
  }

  document.addEventListener('click', function (ev) {
    var p = ev.target.closest ? ev.target.closest('button') : null;
    if (p && !p.classList.contains('meteo-nav') && !p.closest('.meteo')) {
      document.querySelectorAll('.meteo-nav').forEach(function (n) { n.classList.remove('attivo', 'active'); });
    }
  }, true);

  new MutationObserver(aggiungiVoceMenu).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', aggiungiVoceMenu);
  else aggiungiVoceMenu(); setInterval(aggiungiVoceMenu, 2000);
})();
/* Meteo anche nella lista Altro su cellulare */
(function(){function altro(){var btns=Array.prototype.slice.call(document.querySelectorAll('main button')).filter(function(b){return !b.closest('nav')&&!b.classList.contains('meteo-altro');});var rub=btns.filter(function(b){return /rubrica emergenza/i.test(b.textContent);})[0];if(!rub)return;var lista=rub.parentElement;if(!lista||lista.querySelector('.meteo-altro'))return;var voce=rub.cloneNode(true);voce.removeAttribute('id');voce.classList.add('meteo-altro');voce.innerHTML='🌦️ Meteo Provincia di Rieti';voce.addEventListener('click',function(ev){ev.preventDefault();var m=document.querySelector('.meteo-nav');if(m)m.click();});lista.insertBefore(voce,rub);}setInterval(altro,1500);altro();})();

/* Icona Meteo SVG a linea, stesso stile delle altre voci; voce anche nella barra bassa */
(function(){var svg='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 2v1.5M2 8h1.5M3.8 3.8l1 1M12.2 3.8l-1 1"/><path d="M10 20h8.5a3.5 3.5 0 0 0 .6-6.95A5 5 0 0 0 9.6 14 3.2 3.2 0 0 0 10 20z"/></svg>';var st=document.createElement('style');st.textContent='.meteo-nav svg,.meteo-altro svg{width:20px;height:20px;vertical-align:-4px;margin-right:6px}.meteo-basso svg{display:block;margin:0 auto 2px}.meteo-basso.attivo{color:#EDFF00!important}';document.head.appendChild(st);function sistema(){document.querySelectorAll('.meteo-nav,.meteo-altro').forEach(function(b){if(!b.querySelector('svg'))b.innerHTML=b.innerHTML.replace('🌦️',svg);});var navs=Array.prototype.slice.call(document.querySelectorAll('nav'));var basso=navs.filter(function(n){return Array.prototype.some.call(n.querySelectorAll('button'),function(b){return /altro/i.test(b.textContent);});})[0];if(!basso)return;var esistente=basso.querySelector('.meteo-nav');if(esistente){esistente.classList.add('meteo-basso');return;}var btns=Array.prototype.slice.call(basso.querySelectorAll('button'));var inizio=btns.filter(function(b){return /inizio/i.test(b.textContent);})[0]||btns[0];if(!inizio)return;var voce=inizio.cloneNode(true);voce.removeAttribute('id');voce.classList.remove('attivo','active','selezionato');voce.classList.add('meteo-nav','meteo-basso');voce.innerHTML=svg+'<span>Meteo</span>';voce.title='Meteo Provincia di Rieti';voce.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();var m=document.querySelector('.meteo-nav:not(.meteo-basso)');if(m)m.click();voce.classList.add('attivo');});inizio.parentNode.insertBefore(voce,inizio.nextSibling);}document.addEventListener('click',function(ev){var p=ev.target.closest?ev.target.closest('button'):null;if(p&&!p.classList.contains('meteo-basso'))document.querySelectorAll('.meteo-basso').forEach(function(n){n.classList.remove('attivo');});},true);setInterval(sistema,1500);sistema();})();
