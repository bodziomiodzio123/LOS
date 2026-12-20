
function przelaczMotyw() {
    const isDark = document.body.classList.toggle("dark");
    localStorage.setItem("losTheme", isDark ? "dark" : "light");
    const btn = document.getElementById("btnTheme");
    if (btn) btn.innerText = isDark ? "☀️ Tryb jasny" : "🌙 Tryb ciemny";
    if (cachedTerrain) przeliczTylkoRadio();
}


function aktualizujPodpowiedzEIRP() {
    const freqEl = document.getElementById("freq");
    const hintEl = document.getElementById("eirpHint");
    if (!freqEl || !hintEl) return;
    const f = parseFloat(freqEl.value);
    const lteMap = {
        0.9: "<strong>Pasmo:</strong> LTE B8 / 5G n8 (900 MHz) &nbsp;|&nbsp; <strong>Typowy kanał w PL:</strong> 5 MHz &nbsp;|&nbsp; <strong>Realna moc EIRP telefonu:</strong> 19–21 dBm",
        1.8: "<strong>Pasmo:</strong> LTE B3 (1800 MHz) &nbsp;|&nbsp; <strong>Typowy kanał w PL:</strong> 10–20 MHz &nbsp;|&nbsp; <strong>Realna moc EIRP telefonu:</strong> 21–23 dBm",
        2.1: "<strong>Pasmo:</strong> LTE B1 / 5G n1 DSS (2100 MHz) &nbsp;|&nbsp; <strong>Typowy kanał w PL:</strong> 10–15 MHz &nbsp;|&nbsp; <strong>Realna moc EIRP telefonu:</strong> 21–23 dBm",
        2.6: "<strong>Pasmo:</strong> LTE B7 FDD / Plus 5G n38 TDD (2600 MHz) &nbsp;|&nbsp; <strong>Typowy kanał w PL:</strong> 15–20 MHz &nbsp;|&nbsp; <strong>Realna moc EIRP telefonu:</strong> 22–24 dBm",
        3.5: "<strong>Pasmo:</strong> 5G C-Band n78 (3500 MHz) &nbsp;|&nbsp; <strong>Typowy kanał w PL:</strong> 100 MHz &nbsp;|&nbsp; <strong>Realna moc EIRP telefonu:</strong> 23–26 dBm (HPUE)"
    };
    if (lteMap[f]) {
        hintEl.style.display = "block";
        hintEl.innerHTML = lteMap[f];
    } else {
        hintEl.style.display = "none";
    }
}

let chartInstance = null;
let cachedTerrain = null;

function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371, toRad = x => x * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function wgs84To1992(lat, lon) {
    const a = 6378137.0, e2 = 0.00669438002290, k0 = 0.9993, lon0 = 19.0 * Math.PI / 180.0;
    const phi = lat * Math.PI / 180.0, lam = lon * Math.PI / 180.0, ePrime2 = e2 / (1.0 - e2);
    const N = a / Math.sqrt(1.0 - e2 * Math.sin(phi) ** 2);
    const T = Math.tan(phi) ** 2, C = ePrime2 * Math.cos(phi) ** 2, A = Math.cos(phi) * (lam - lon0);
    const M = a * ((1 - e2/4 - 3*e2**2/64 - 5*e2**3/256)*phi - (3*e2/8 + 3*e2**2/32 + 45*e2**3/1024)*Math.sin(2*phi) + (15*e2**2/256 + 45*e2**3/1024)*Math.sin(4*phi) - (35*e2**3/3072)*Math.sin(6*phi));
    return {
        x: (k0 * N * (A + (1 - T + C)*A**3/6 + (5 - 18*T + T**2 + 72*C - 58*ePrime2)*A**5/120) + 500000.0).toFixed(2),
        y: (k0 * (M + N*Math.tan(phi)*(A**2/2 + (5 - T + 9*C + 4*C**2)*A**4/24 + (61 - 58*T + T**2 + 600*C - 330*ePrime2)*A**6/720)) - 5300000.0).toFixed(2)
    };
}

function punktWWielokacie(lat, lon, poly) {
    let inPoly = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].lat, yi = poly[i].lon, xj = poly[j].lat, yj = poly[j].lon;
        if (((yi > lon) !== (yj > lon)) && (lat < (xj - xi) * (lon - yi) / (yj - yi) + xi)) inPoly = !inPoly;
    }
    return inPoly;
}

async function pobierzListeNMT(lista1992) {
    const listParam = lista1992.map(p => `${p.y}%20${p.x}`).join(',');
    const targetUrl = 'https://' + 'services.gugik.gov.' + `pl/nmt/?request=GetHByPointList&list=${listParam}`;
    const proxyUrl = 'https://' + 'gugik-proxy.boguslaw-gutomski.workers.' + 'dev/?url=' + encodeURIComponent(targetUrl);
    const res = await fetch(proxyUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const wyniki = text.trim().split(/[,\r\n]+/).filter(Boolean).map(l => parseFloat(l.trim().split(/\s+/).pop()));
    if (!wyniki.length || wyniki.some(isNaN)) throw new Error("Brak danych NMT (sprawdź czy punkty leżą w Polsce)");
    return wyniki;
}

function ocenLinkRadiowy(ratio, distKm, freqGHz, obs, eirpDbm, mimoMode, bwMhz) {
    const safeDist = Math.max(distKm, 0.02);
    // Tłumienie wolnej przestrzeni FSPL [dB]
    const fspl = 92.45 + 20 * Math.log10(safeDist) + 20 * Math.log10(freqGHz);

    // Typowy zysk anteny odbiorczej dla danego pasma (np. panel MIMO dla LTE/5.8 GHz, czasza dla 17-80 GHz)
    let rxGain = 14;
    if (freqGHz <= 0.9) rxGain = 11;
    else if (freqGHz <= 3.6) rxGain = 17;
    else if (freqGHz <= 5.8) rxGain = 20;
    else if (freqGHz <= 24) rxGain = 32;
    else if (freqGHz <= 38) rxGain = 36;
    else rxGain = 38;

    // Stałe tłumienie atmosferyczne (dla 60 GHz pochłanianie tlenowe ~15 dB/km)
    const oxyLoss = (freqGHz === 60) ? 15.0 * distKm : (freqGHz === 80 ? 0.4 * distKm : 0.01 * distKm);

    // Strata dyfrakcyjna wynikająca z zasłonięcia strefy Fresnela [dB]
    let diffractionLoss = 0;
    if (ratio < 0.6 && ratio >= 0) {
        // Czystość od 60% do 0% (linia LoS na granicy przeszkody -> ok. 6 dB straty dyfrakcyjnej)
        diffractionLoss = ((0.6 - ratio) / 0.6) * 6.5;
    } else if (ratio < 0) {
        // Przeszkoda przecina główną linię wzroku (NLOS)
        const depth = Math.abs(ratio); // w wielokrotnościach promienia Fresnela
        const obsFactor = (obs === "las/drzewa") ? (freqGHz <= 1.8 ? 8 : (freqGHz <= 5.8 ? 14 : 26)) : 22;
        diffractionLoss = 6.5 + depth * obsFactor;
    }

    // Poziom odbieranego sygnału RSL [dBm]
    const mimoGain = mimoMode === 4 ? 5.5 : (mimoMode === 2 ? 3.0 : 0.0);
    const rsl = eirpDbm - fspl - oxyLoss - diffractionLoss + rxGain + mimoGain;

    // Przesunięcie progu czułości wynikające z szerokości kanału (względem referencyjnych 20 MHz: 10*log10(BW/20))
    const safeBw = Math.max(bwMhz, 0.5);
    const isCellular = freqGHz <= 3.6;
    const cellBonus = isCellular ? 15 : 0; // Odbiorniki LTE/5G osiągają wysokie MCS przy niższym RSL niż radiolinie PtP
    const bwNoiseShift = 10 * Math.log10(safeBw / 20) - cellBonus;

    // Skalowanie strumieni SISO (1x1), MIMO 2x2 lub MIMO 4x4
    let effectiveStreams = mimoMode;
    let mimoNote = mimoMode === 1 ? "SISO 1x1" : (mimoMode === 2 ? "MIMO 2x2" : "MIMO 4x4");
    if (mimoMode === 4 && (ratio < 0.5 || rsl < -58 + bwNoiseShift)) {
        effectiveStreams = ratio < 0.2 ? 1.5 : 2.5;
        mimoNote = "MIMO 4x4 (degradacja strumieni)";
    } else if (mimoMode === 2 && ratio < 0) {
        effectiveStreams = 1.2;
        mimoNote = "MIMO 2x2 (1 strumień w NLOS)";
    }
    const streamMultiplier = effectiveStreams / 2;

    // Wydajność widmowa [Mbps na 1 MHz dla MIMO 2x2] oraz progi RSL zależne od szerokości kanału
    let mod, spectralEff, color, advice;
    if (rsl >= -54 + bwNoiseShift && freqGHz >= 17) {
        mod = `1024-QAM (${mimoNote})`;
        spectralEff = 8.2;
        color = "#16a34a";
        advice = `Bardzo silny sygnał dla kanału ${safeBw} MHz — maksymalna modulacja 1024-QAM.`;
    } else if (rsl >= -59 + bwNoiseShift) {
        mod = `256-QAM (${mimoNote})`;
        spectralEff = 7.2;
        color = "#16a34a";
        advice = `Wysoki zapas sygnału dla kanału ${safeBw} MHz — stabilna praca w 256-QAM.`;
    } else if (rsl >= -67 + bwNoiseShift) {
        mod = `64-QAM (${mimoNote})`;
        spectralEff = 5.2;
        color = "#22c55e";
        advice = `Dobry budżet mocy dla ${safeBw} MHz (64-QAM). Zawężenie kanału lub podniesienie masztu podbije do 256-QAM.`;
    } else if (rsl >= -75 + bwNoiseShift) {
        mod = `16-QAM (${mimoNote})`;
        spectralEff = 3.1;
        color = "#d97706";
        advice = `Średni poziom sygnału dla kanału ${safeBw} MHz (16-QAM). Zmniejszenie szerokości kanału poprawi odstęp od szumu.`;
    } else if (rsl >= -84 + bwNoiseShift) {
        mod = `QPSK / BPSK (${mimoNote})`;
        spectralEff = 1.2;
        color = "#ea580c";
        advice = `Słaby sygnał na granicy czułości odbiornika dla ${safeBw} MHz. Zalecany węższy kanał lub wyższy maszt.`;
    } else {
        mod = "Brak synchronizacji (No Link)";
        spectralEff = 0;
        color = "#b91c1c";
        advice = `Odebrany sygnał (${rsl.toFixed(1)} dBm) jest poniżej progu czułości (${(-84 + bwNoiseShift).toFixed(1)} dBm) dla kanału ${safeBw} MHz.`;
    }

    const rawMbps = safeBw * spectralEff * streamMultiplier;
    const mbps = spectralEff > 0 ? `~${rawMbps < 10 ? rawMbps.toFixed(1) : Math.round(rawMbps)} Mbps` : "0 Mbps (Brak linku)";

    const losText = ratio >= 0.6 ? "Czysty LoS (100%)" : (ratio >= 0 ? `Częściowy Fresnel (${Math.round(ratio*100)}%)` : `NLOS (Blokada: ${obs})`);
    const fresnelText = ratio >= 0 ? `${Math.round(ratio*100)}% (${obs})` : `0% (${obs})`;
    const rslText = `${rsl.toFixed(1)} dBm (FSPL: ${fspl.toFixed(1)} dB${diffractionLoss > 0 ? ", przeszkoda: -" + diffractionLoss.toFixed(1) + " dB" : ""})`;

    // Dostępność roczna dla pogody w Polsce (ITU-R P.838) z uwzględnieniem zapasu nad progiem -84 dBm
    const coeffs = {
        0.9: { k: 0.00003, a: 0.80, oxy: 0.0 },
        1.8: { k: 0.00008, a: 0.85, oxy: 0.0 },
        2.1: { k: 0.00009, a: 0.85, oxy: 0.0 },
        2.4: { k: 0.00010, a: 0.85, oxy: 0.0 },
        2.6: { k: 0.00012, a: 0.88, oxy: 0.0 },
        3.5: { k: 0.00025, a: 0.96, oxy: 0.0 },
        5.4: { k: 0.00150, a: 1.14, oxy: 0.01 },
        5.8: { k: 0.00180, a: 1.15, oxy: 0.01 },
        17:  { k: 0.05500, a: 1.12, oxy: 0.05 },
        24:  { k: 0.12500, a: 1.08, oxy: 0.18 },
        38:  { k: 0.34000, a: 0.94, oxy: 0.12 },
        60:  { k: 0.86000, a: 0.76, oxy: 15.0 },
        80:  { k: 1.15000, a: 0.72, oxy: 0.40 }
    };
    const c = coeffs[freqGHz] || coeffs[5.8];
    const rFactor = 1 / (1 + distKm / (35 * Math.exp(-0.015 * 35)));
    const rainAtten001 = c.k * Math.pow(35, c.a) * (distKm * rFactor);
    const fadeMargin = rsl - (-84 + bwNoiseShift); // Realny zapas nad progiem zerwania łącza [dB]

    let availPct = "0.000%";
    if (fadeMargin > 0) {
        if (rainAtten001 <= fadeMargin * 0.45) availPct = "99.999%";
        else if (rainAtten001 <= fadeMargin * 0.75) availPct = "99.995%";
        else if (rainAtten001 <= fadeMargin) availPct = "99.990%";
        else if (rainAtten001 <= fadeMargin * 1.35) availPct = "99.950%";
        else if (rainAtten001 <= fadeMargin * 1.8) availPct = "99.850%";
        else availPct = "98.500%";
    }

    return { losText, fresnelText, rslText, mod, mbps, availPct, advice, color, fadeMargin, rainAtten001 };
}
async function generuj() {
    const btn = document.getElementById('btnGen'), status = document.getElementById('status');
    btn.disabled = true; status.innerText = "Pobieranie danych GUGiK (1m), OSM oraz obliczanie budżetu EIRP i strefy Fresnela...";
    try {
        const [latA, lonA] = document.getElementById('ptA').value.split(',').map(Number);
        const [latB, lonB] = document.getElementById('ptB').value.split(',').map(Number);
        const hA = parseFloat(document.getElementById('hA').value) || 0, hB = parseFloat(document.getElementById('hB').value) || 0;
        const freqGHz = parseFloat(document.getElementById('freq').value) || 5.8;
        const eirpDbm = parseFloat(document.getElementById('eirp').value);
        const mimoMode = parseInt(document.getElementById('mimo').value) || 2;
    const bwVal = parseFloat((document.getElementById('bw').value || "20").replace(",", ".")) || 20;
        if ([latA, lonA, latB, lonB, eirpDbm].some(isNaN)) throw new Error("Niepoprawny format współrzędnych lub mocy EIRP.");

        const N = 65, punkty = new Array();
        for (let i = 0; i < N; i++) {
            const t = i / (N - 1), lat = latA + t * (latB - latA), lon = lonA + t * (lonB - lonA);
            punkty.push({ latitude: lat, longitude: lon, p1992: wgs84To1992(lat, lon) });
        }

        const minLat = Math.min(latA, latB) - 0.005, maxLat = Math.max(latA, latB) + 0.005;
        const minLon = Math.min(lonA, lonB) - 0.005, maxLon = Math.max(lonA, lonB) + 0.005;
        const q = `[out:json][timeout:25];(nwr["landuse"~"forest|meadow|grass|recreation_ground"](${minLat},${minLon},${maxLat},${maxLon});nwr["natural"~"wood|scrub|heath|grassland"](${minLat},${minLon},${maxLat},${maxLon});nwr["leisure"~"park|nature_reserve"](${minLat},${minLon},${maxLat},${maxLon});nwr["building"](${minLat},${minLon},${maxLat},${maxLon}););out geom;`;
        const osmUrl = 'https://' + 'overpass-api.' + 'de/api/interpreter';

        const [nmt, osmRes] = await Promise.all([
            pobierzListeNMT(punkty.map(p => p.p1992)),
            fetch(osmUrl, { method: "POST", body: "data=" + encodeURIComponent(q) }).then(r => r.ok ? r.json() : { elements: new Array() }).catch(() => ({ elements: new Array() }))
        ]);

        const lasy = new Array(), budynki = new Array();
        for (const el of (osmRes.elements || new Array())) {
            const geoms = new Array();
            if (el.geometry && el.geometry.length > 2) geoms.push(el.geometry);
            if (el.members) el.members.forEach(m => { if (m.role === "outer" && m.geometry && m.geometry.length > 2) geoms.push(m.geometry); });
            geoms.forEach(g => {
                if (el.tags && el.tags.building) budynki.push({ g, h: parseFloat(el.tags.height) || (parseInt(el.tags["building:levels"]) * 3.2) || 9 });
                else lasy.push(g);
            });
        }

        const zielenData = new Array(), budynkiData = new Array(), maxTop = new Array(), obsType = new Array();
        punkty.forEach((p, i) => {
            const bud = budynki.find(b => punktWWielokacie(p.latitude, p.longitude, b.g));
            const las = lasy.some(poly => punktWWielokacie(p.latitude, p.longitude, poly));
            if (bud) { const top = nmt[i] + bud.h; budynkiData.push(top); zielenData.push(null); maxTop.push(top); obsType.push("budynek"); }
            else if (las) { const top = nmt[i] + 10; zielenData.push(top); budynkiData.push(null); maxTop.push(top); obsType.push("las/drzewa"); }
            else { zielenData.push(null); budynkiData.push(null); maxTop.push(nmt[i]); obsType.push("teren"); }
        });

        cachedTerrain = { latA, lonA, latB, lonB, N, punkty, nmt, zielenData, budynkiData, maxTop, obsType };
        const btnRec = document.getElementById('btnRecalc');
        if (btnRec) btnRec.disabled = false;
        przeliczTylkoRadio();
    } catch (err) {
        status.innerText = "Błąd: " + err.message;
    } finally {
        btn.disabled = false;
    }
}

function przeliczTylkoRadio() {
    if (!cachedTerrain) return;
    const status = document.getElementById('status');
    const { latA, lonA, latB, lonB, N, punkty, nmt, zielenData, budynkiData, maxTop, obsType } = cachedTerrain;
    const hA = parseFloat(document.getElementById('hA').value) || 0;
    const hB = parseFloat(document.getElementById('hB').value) || 0;
    const freqGHz = parseFloat(document.getElementById('freq').value) || 5.8;
    const eirpDbm = parseFloat(document.getElementById('eirp').value);
    const mimoMode = parseInt(document.getElementById('mimo').value) || 2;
    const bwVal = parseFloat((document.getElementById('bw').value || "20").replace(",", ".")) || 20;
    if (isNaN(eirpDbm)) { status.innerText = "Błąd: Podaj poprawną moc EIRP."; return; }

    const distKm = haversine(latA, lonA, latB, lonB), distM = distKm * 1000;
        const startH = nmt[0] + hA, endH = nmt[N - 1] + hB, R_eff = 6371000 * (4 / 3);
        const losLine = new Array(), f100 = new Array(), f100Top = new Array(), f60 = new Array();
        let minRatio = Infinity, worstObs = "brak";

        for (let i = 0; i < N; i++) {
            const d1 = (i / (N - 1)) * distM, d2 = distM - d1, t = i / (N - 1);
            const losH = startH + t * (endH - startH) - (d1 * d2) / (2 * R_eff);
            losLine.push(losH);
            const r1 = (i > 0 && i < N - 1 && distKm > 0) ? 17.32 * Math.sqrt(((d1/1000) * (d2/1000)) / (freqGHz * distKm)) : 0;
            f100.push(losH - r1); f100Top.push(losH + r1); f60.push(losH - 0.6 * r1);
            if (r1 > 0) {
                const ratio = (losH - maxTop[i]) / r1;
                if (ratio < minRatio) { minRatio = ratio; worstObs = obsType[i]; }
            }
        }
        if (minRatio === Infinity) minRatio = 1.0;

        const rap = ocenLinkRadiowy(minRatio, distKm, freqGHz, worstObs, eirpDbm, mimoMode, bwVal);
        const box = document.getElementById('radioReport');
        box.style.display = 'block'; box.style.borderLeftColor = rap.color;
        const freqLabel = freqGHz < 3 ? `${Math.round(freqGHz * 1000)} MHz` : `${freqGHz} GHz`;
        document.getElementById('radioHeadline').innerText = `Analiza linku ${freqLabel} | Kanał: ${bwVal} MHz | EIRP: ${eirpDbm} dBm | Dystans: ${distKm.toFixed(2)} km (Maszty ${hA}m / ${hB}m):`;
        document.getElementById('mLos').innerText = rap.losText; document.getElementById('mLos').style.color = rap.color;
        document.getElementById('mFresnel').innerText = rap.fresnelText;
        document.getElementById('mRsl').innerText = rap.rslText;
        document.getElementById('mMod').innerText = rap.mod;
        document.getElementById('mMbps').innerText = rap.mbps;
        document.getElementById('mAvail').innerText = rap.availPct;
        document.getElementById('radioAdvice').innerText = `${rap.advice} Zapas sygnału (Fade Margin): ${rap.fadeMargin.toFixed(1)} dB | Tłumienie ulewy 35 mm/h: ${rap.rainAtten001.toFixed(1)} dB.`;

        if (chartInstance) chartInstance.destroy();
        chartInstance = new Chart(document.getElementById('wykres').getContext('2d'), {
            type: 'line',
            data: {
                labels: punkty.map((_, i) => ((i / (N - 1)) * distKm).toFixed(2) + " km"),
                datasets: [
                    { label: 'Linia widoczności LoS', data: losLine, borderColor: '#0284c7', borderWidth: 2, borderDash: Array.of(6, 4), fill: false, pointRadius: 0 },
                    { label: '60% strefy Fresnela', data: f60, borderColor: '#38bdf8', borderWidth: 1.5, borderDash: Array.of(2, 4), fill: false, pointRadius: 0 },
                    { label: `100% 1. strefy Fresnela (${freqLabel})`, data: f100Top, borderColor: 'rgba(2,132,199,0.5)', backgroundColor: 'rgba(56,189,248,0.16)', borderWidth: 1, fill: '+1', pointRadius: 0 },
                    { label: 'Dolna granica Fresnela', data: f100, borderColor: 'rgba(2,132,199,0.5)', borderWidth: 1, fill: false, pointRadius: 0 },
                    { label: 'Budynki (OSM)', data: budynkiData, borderColor: '#b71c1c', backgroundColor: 'rgba(183,28,28,0.8)', fill: 6, stepped: 'middle', pointRadius: 0 },
                    { label: 'Zieleń / Lasy (OSM)', data: zielenData, borderColor: '#2e7d32', backgroundColor: 'rgba(46,125,50,0.8)', fill: 6, tension: 0.15, pointRadius: 0 },
                    { label: 'Grunt (GUGiK NMT 1m) [m n.p.m.]', data: nmt, borderColor: '#4e342e', backgroundColor: 'rgba(141,123,104,0.55)', fill: 'start', tension: 0.1, pointRadius: 1.5 }
                ]
            },
            options: {
                responsive: true,
                interaction: { mode: 'index', intersect: false },
                plugins: { legend: { labels: { color: document.body.classList.contains("dark") ? '#e2e8f0' : '#334155' } } },
                scales: {
                    x: { ticks: { color: document.body.classList.contains("dark") ? '#94a3b8' : '#475569' }, grid: { color: document.body.classList.contains("dark") ? 'rgba(148,163,184,0.12)' : 'rgba(0,0,0,0.08)' } },
                    y: { ticks: { color: document.body.classList.contains("dark") ? '#94a3b8' : '#475569' }, grid: { color: document.body.classList.contains("dark") ? 'rgba(148,163,184,0.12)' : 'rgba(0,0,0,0.08)' }, title: { display: true, text: 'Wysokość [m n.p.m.]', color: document.body.classList.contains("dark") ? '#cbd5e1' : '#334155' } }
                }
            }
        });
        status.innerText = `Przeliczono lokalnie (0 zapytań do serwera)! Dystans: ${distKm.toFixed(2)} km (${freqLabel}, Kanał: ${bwVal} MHz | EIRP: ${eirpDbm} dBm).`;
}


window.addEventListener("DOMContentLoaded", () => {
    if (localStorage.getItem("losTheme") === "dark") { document.body.classList.add("dark"); const b = document.getElementById("btnTheme"); if (b) b.innerText = "☀️ Tryb jasny"; }
    aktualizujPodpowiedzEIRP();
    ["hA", "hB", "freq", "bw", "eirp", "mimo"].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener("input", () => { if (cachedTerrain) przeliczTylkoRadio(); });
            el.addEventListener("change", () => { if (localStorage.getItem("losTheme") === "dark") { document.body.classList.add("dark"); const b = document.getElementById("btnTheme"); if (b) b.innerText = "☀️ Tryb jasny"; }
    aktualizujPodpowiedzEIRP(); if (cachedTerrain) przeliczTylkoRadio(); });
        }
    });
});
