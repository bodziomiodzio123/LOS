let chartInstance = null;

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


function obliczDostepnoscPogodowa(distKm, freqGHz, minRatio) {
    if (minRatio < 0) return { avail: "0% (Brak LoS)", rainLoss: "N/A", note: "Brak widoczności optycznej uniemożliwia pracę łącza niezależnie od pogody." };
    // Współczynniki tłumienia jednostkowego gamma = k * R^alpha (ITU-R P.838-3, polaryzacja pozioma/pionowa)
    const coeffs = {
        2.4: { k: 0.0001, a: 0.85, oxy: 0.0 },
        5.8: { k: 0.0018, a: 1.15, oxy: 0.01 },
        17:  { k: 0.055,  a: 1.12, oxy: 0.05 },
        24:  { k: 0.125,  a: 1.08, oxy: 0.18 },
        60:  { k: 0.86,   a: 0.76, oxy: 15.0 },
        80:  { k: 1.15,   a: 0.72, oxy: 0.40 }
    };
    const c = coeffs[freqGHz] || coeffs[5.8];
    // Współczynnik redukcji długości komórki burzowej r (ITU-R P.530) dla Polski (R0.01 = 35 mm/h)
    const rFactor = 1 / (1 + distKm / (35 * Math.exp(-0.015 * 35)));
    const effDist = distKm * rFactor;
    const rainAtten001 = c.k * Math.pow(35, c.a) * effDist; // Tłumienie w ulewie (0.01% roku = 52 min/rok)
    const totalFade001 = rainAtten001 + (c.oxy * distKm);

    // Typowy zapas energetyczny (Fade Margin) profesjonalnych radiolinii PtP (ok. 22-28 dB)
    const fadeMargin = freqGHz <= 5.8 ? 28 : (freqGHz <= 24 ? 25 : 22);
    const fresnelPenalty = minRatio < 0.6 ? (0.6 - minRatio) * 18 : 0;
    const netMargin = fadeMargin - fresnelPenalty;

    let sla, outageMin;
    if (totalFade001 <= netMargin * 0.45) {
        sla = "99.999%"; outageMin = "< 5 min / rok";
    } else if (totalFade001 <= netMargin * 0.75) {
        sla = "99.995%"; outageMin = "~26 min / rok";
    } else if (totalFade001 <= netMargin) {
        sla = "99.99%"; outageMin = "~53 min / rok";
    } else if (totalFade001 <= netMargin * 1.35) {
        sla = "99.95%"; outageMin = "~4.4 godz. / rok";
    } else if (totalFade001 <= netMargin * 1.8) {
        sla = "99.85%"; outageMin = "~13 godz. / rok";
    } else {
        sla = "< 99.5%"; outageMin = "> 40 godz. / rok (zbyt długi dystans)";
    }

    return {
        avail: `${sla} (${outageMin})`,
        note: `Tłumienie ulewy (35 mm/h): ${rainAtten001.toFixed(1)} dB${c.oxy > 1 ? " + tlen: " + (c.oxy*distKm).toFixed(1) + " dB" : ""}. Zapas sygnału netto: ${netMargin.toFixed(1)} dB.`
    };
}

function ocenLinkRadiowy(ratio, distKm, freqGHz, obs) {
    let maxMbps = freqGHz <= 2.4 ? 150 : freqGHz <= 5.8 ? 650 : freqGHz <= 17 ? 1000 : freqGHz <= 24 ? 1400 : freqGHz <= 60 ? 2500 : 5000;
    if (freqGHz === 60 && distKm > 1.8) maxMbps *= 0.25;
    else if (freqGHz === 60 && distKm > 1.0) maxMbps *= 0.6;
    else if (freqGHz === 24 && distKm > 6) maxMbps *= 0.5;

    if (ratio >= 0.6) return { los: "Czysty LoS (100%)", fresnel: `${Math.round(ratio*100)}% (Norma >60%)`, mod: freqGHz >= 24 ? "256/1024-QAM (MCS 9–11)" : "256-QAM (MCS 9)", mbps: `~${Math.round(maxMbps)} Mbps`, advice: "Idealne warunki radiowe. Brak przeszkód tłumiących sygnał.", color: "#16a34a" };
    if (ratio >= 0.2) { const f = 0.45 + (ratio - 0.2)*1.1; return { los: "Częściowo przesłonięty", fresnel: `${Math.round(ratio*100)}% (${obs})`, mod: "64-QAM / 16-QAM (MCS 5–7)", mbps: `~${Math.round(maxMbps*f)} Mbps`, advice: `Wiązka zahacza o ${obs}. Podnieś maszty, aby uzyskać >60% czystości.`, color: "#d97706" }; }
    if (ratio >= 0.0) { const f = 0.12 + ratio*1.5; return { los: "Na granicy (Grazing LoS)", fresnel: `${Math.round(ratio*100)}% (${obs})`, mod: "QPSK / 16-QAM (MCS 1–3)", mbps: `~${Math.round(maxMbps*f)} Mbps`, advice: `Silna dyfrakcja na przeszkodzie (${obs}). Ryzyko zrywania przy opadach.`, color: "#ea580c" }; }
    if (obs === "las/drzewa" && freqGHz <= 5.8 && Math.abs(ratio) < 0.8) return { los: "NLOS (Przez korony drzew)", fresnel: `0% (${obs})`, mod: "BPSK / QPSK (MCS 0–1)", mbps: `~${Math.max(5, Math.round(maxMbps*0.08))} Mbps`, advice: "Główna linia wzroku przechodzi przez drzewa. Pasma 24/60/80 GHz nie zadziałają.", color: "#dc2626" };
    return { los: "Brak widoczności (NLOS)", fresnel: `0% (Blokada: ${obs})`, mod: "Brak synchronizacji", mbps: "0 Mbps (Brak linku)", advice: `Przeszkoda (${obs}) całkowicie blokuje linię wzroku. Podnieś maszty.`, color: "#b91c1c" };
}
async function generuj() {
    const btn = document.getElementById('btnGen'), status = document.getElementById('status');
    btn.disabled = true; status.innerText = "Pobieranie danych GUGiK (1m), OSM oraz obliczanie strefy Fresnela...";
    try {
        const [latA, lonA] = document.getElementById('ptA').value.split(',').map(Number);
        const [latB, lonB] = document.getElementById('ptB').value.split(',').map(Number);
        const hA = parseFloat(document.getElementById('hA').value) || 0, hB = parseFloat(document.getElementById('hB').value) || 0;
        const freqGHz = parseFloat(document.getElementById('freq').value) || 5.8;
        if ([latA, lonA, latB, lonB].some(isNaN)) throw new Error("Niepoprawny format współrzędnych.");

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

        const distKm = haversine(latA, lonA, latB, lonB), distM = distKm * 1000;
        const startH = nmt[0] + hA, endH = nmt[N - 1] + hB, R_eff = 6371000 * (4 / 3);
        const losLine = new Array(), f100 = new Array(), f100Top = new Array(), f60 = new Array();
        let minRatio = Infinity, worstObs = "brak";

        for (let i = 0; i < N; i++) {
            const d1 = (i / (N - 1)) * distM, d2 = distM - d1, t = i / (N - 1);
            const losH = startH + t * (endH - startH) - (d1 * d2) / (2 * R_eff);
            losLine.push(losH);
            const r1 = (i > 0 && i < N - 1 && distKm > 0) ? 17.32 * Math.sqrt(((d1/1000) * (d2/1000)) / (freqGHz * distKm)) : 0;
            f100.push(losH - r1); f100Top.push(losH + r1); f100Top.push(losH + r1); f60.push(losH - 0.6 * r1);
            if (r1 > 0) {
                const ratio = (losH - maxTop[i]) / r1;
                if (ratio < minRatio) { minRatio = ratio; worstObs = obsType[i]; }
            }
        }
        if (minRatio === Infinity) minRatio = 1.0;

        const rap = ocenLinkRadiowy(minRatio, distKm, freqGHz, worstObs);
        const box = document.getElementById('radioReport');
        box.style.display = 'block'; box.style.borderLeftColor = rap.color;
        document.getElementById('radioHeadline').innerText = `Analiza linku ${freqGHz} GHz (${distKm.toFixed(2)} km, maszty ${hA}m / ${hB}m):`;
        document.getElementById('mLos').innerText = rap.los; document.getElementById('mLos').style.color = rap.color;
        document.getElementById('mFresnel').innerText = rap.fresnel;
        document.getElementById('mMod').innerText = rap.mod;
        document.getElementById('mMbps').innerText = rap.mbps;
        const pogoda = obliczDostepnoscPogodowa(distKm, freqGHz, minRatio);
        document.getElementById('mAvail').innerText = pogoda.avail;
        document.getElementById('radioAdvice').innerText = rap.advice + " " + pogoda.note;

        if (chartInstance) chartInstance.destroy();
        chartInstance = new Chart(document.getElementById('wykres').getContext('2d'), {
            type: 'line',
            data: {
                labels: punkty.map((_, i) => ((i / (N - 1)) * distKm).toFixed(2) + " km"),
                datasets: [
                    { label: 'Linia widoczności LoS', data: losLine, borderColor: '#0284c7', borderWidth: 2, borderDash: Array.of(6, 4), fill: false, pointRadius: 0 },
                    { label: '60% strefy Fresnela', data: f60, borderColor: '#38bdf8', borderWidth: 1.5, borderDash: Array.of(2, 4), fill: false, pointRadius: 0 },
                    { label: `100% 1. strefy Fresnela (${freqGHz} GHz)`, data: f100Top, borderColor: 'rgba(2,132,199,0.5)', backgroundColor: 'rgba(56,189,248,0.16)', borderWidth: 1, fill: '+1', pointRadius: 0 },
                    { label: 'Dolna granica Fresnela', data: f100, borderColor: 'rgba(2,132,199,0.5)', borderWidth: 1, fill: false, pointRadius: 0 },
                    { label: 'Budynki (OSM)', data: budynkiData, borderColor: '#b71c1c', backgroundColor: 'rgba(183,28,28,0.8)', fill: 6, stepped: 'middle', pointRadius: 0 },
                    { label: 'Zieleń / Lasy (OSM)', data: zielenData, borderColor: '#2e7d32', backgroundColor: 'rgba(46,125,50,0.8)', fill: 6, tension: 0.15, pointRadius: 0 },
                    { label: 'Grunt (GUGiK NMT 1m) [m n.p.m.]', data: nmt, borderColor: '#4e342e', backgroundColor: 'rgba(141,123,104,0.55)', fill: 'start', tension: 0.1, pointRadius: 1.5 }
                ]
            },
            options: { responsive: true, interaction: { mode: 'index', intersect: false }, scales: { y: { title: { display: true, text: 'Wysokość [m n.p.m.]' } } } }
        });
        status.innerText = `Gotowe! Dystans: ${distKm.toFixed(2)} km (65 punktów GUGiK 1m + analiza ${freqGHz} GHz).`;
    } catch (err) {
        status.innerText = "Błąd: " + err.message;
    } finally {
        btn.disabled = false;
    }
}
