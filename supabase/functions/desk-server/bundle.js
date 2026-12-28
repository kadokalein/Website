// src/server/env.js
var values = /* @__PURE__ */ new Map();
Object.defineProperty(globalThis, "localStorage", {
	configurable: true,
	value: {
		getItem: (k) => values.get(k) ?? null,
		setItem: (k, v) => {
			values.set(k, String(v));
		},
		removeItem: (k) => {
			values.delete(k);
		}
	}
});
var env = (name) => globalThis.Deno?.env.get(name) ?? "";
// src/server/db.js
function serviceKey() {
	const legacy = env("SUPABASE_SERVICE_ROLE_KEY");
	if (legacy) return legacy;
	try {
		return Object.values(JSON.parse(env("SUPABASE_SECRET_KEYS")))[0] ?? "";
	} catch {
		return "";
	}
}
async function db(path, { method = "GET", body, prefer } = {}) {
	const key = serviceKey();
	const res = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, {
		method,
		body: body === void 0 ? void 0 : JSON.stringify(body),
		signal: AbortSignal.timeout(15e3),
		headers: {
			apikey: key,
			...key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` },
			"Content-Type": "application/json",
			...prefer ? { Prefer: prefer } : {}
		}
	});
	const text = await res.text();
	const json = text ? JSON.parse(text) : null;
	if (!res.ok) throw Object.assign(/* @__PURE__ */ new Error(`Database: ${json?.message ?? res.status}`), { code: json?.code });
	return json;
}
var rpc = (name, args = {}) => db(`rpc/${name}`, {
	method: "POST",
	body: args
});
var through = (data, stream) => new Response(new Blob([data]).stream().pipeThrough(stream));
async function cacheGet(key) {
	const rows = await db(`desk_server_cache?key=eq.${encodeURIComponent(key)}&select=value`);
	if (!rows[0]) return null;
	return through(Uint8Array.from(atob(rows[0].value), (c) => c.charCodeAt(0)), new DecompressionStream("gzip")).text();
}
async function cacheSet(key, text) {
	const bytes = new Uint8Array(await through(text, new CompressionStream("gzip")).arrayBuffer());
	let s = "";
	for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
	await db("desk_server_cache", {
		method: "POST",
		body: {
			key,
			value: btoa(s),
			updated_at: (/* @__PURE__ */ new Date()).toISOString()
		},
		prefer: "resolution=merge-duplicates,return=minimal"
	});
}
// src/server/platform.js
var PUBLIC_SITE = "https://pprograms.com/";
var pageLink = (hash = "#/desk") => `${PUBLIC_SITE}${String(hash).startsWith("#") ? hash : `#${hash}`}`;
var guard = async () => "the server is not ready";
var setGuard = (fn) => {
	guard = fn;
};
var busy = /* @__PURE__ */ new Set();
async function settled(ms) {
	const end = Date.now() + ms;
	while (busy.size && Date.now() < end) await Promise.race([Promise.allSettled([...busy]), new Promise((r) => setTimeout(r, end - Date.now()))]);
}
function nativeRequest(url, options) {
	const p = send(url, options);
	busy.add(p);
	p.catch(() => {}).finally(() => busy.delete(p));
	return p;
}
async function send(url, { method = "GET", headers = {}, body, timeoutMs = 3e4 } = {}) {
	if (method !== "GET" && new URL(url).hostname === "api.coinbase.com") {
		const why = await guard(url, body);
		if (why) return {
			ok: false,
			status: 409,
			text: JSON.stringify({ message: `Not sent: ${why}` }),
			headers: {}
		};
	}
	const res = await fetch(url, {
		method,
		headers,
		body: body || void 0,
		signal: AbortSignal.timeout(timeoutMs)
	});
	return {
		ok: res.ok,
		status: res.status,
		text: await res.text(),
		headers: Object.fromEntries(res.headers)
	};
}
// src/server/claims.js
var user = null;
var setClaimUser = (id) => {
	user = id;
};
async function claimTrade(tradeId) {
	const id = String(tradeId);
	try {
		await db("live_trade_claims", {
			method: "POST",
			body: {
				user_id: user,
				trade_id: id,
				device_id: "server"
			},
			prefer: "return=minimal"
		});
		return "mine";
	} catch (e) {
		if (e.code !== "23505") return "unknown";
		try {
			const rows = await db(`live_trade_claims?user_id=eq.${user}&trade_id=eq.${encodeURIComponent(id)}&select=device_id`);
			return rows[0] ? rows[0].device_id === "server" ? "mine" : "taken" : "unknown";
		} catch {
			return "unknown";
		}
	}
}
// src/constants.js
var DESK_SYMBOLS = [
	"BTC",
	"ETH",
	"SOL",
	"XRP",
	"DOGE",
	"ADA",
	"AVAX",
	"LINK",
	"LTC",
	"BCH",
	"DOT",
	"NEAR",
	"ATOM",
	"XLM",
	"HBAR",
	"SUI",
	"APT",
	"ARB",
	"OP",
	"INJ",
	"ICP",
	"ALGO",
	"STX",
	"TAO",
	"HYPE",
	"RENDER",
	"ONDO",
	"ENA"
];
// src/desk/chart/ta.js
function emaSeries(values, period) {
	const out = new Array(values.length).fill(null);
	if (values.length < period) return out;
	const k = 2 / (period + 1);
	let e = 0;
	for (let i = 0; i < period; i++) e += values[i];
	e /= period;
	out[period - 1] = e;
	for (let i = period; i < values.length; i++) {
		e = values[i] * k + e * (1 - k);
		out[i] = e;
	}
	return out;
}
function smaSeries(values, period) {
	const out = new Array(values.length).fill(null);
	let sum = 0;
	for (let i = 0; i < values.length; i++) {
		sum += values[i];
		if (i >= period) sum -= values[i - period];
		if (i >= period - 1) out[i] = sum / period;
	}
	return out;
}
function atrSeries(candles, period = 14) {
	const out = new Array(candles.length).fill(null);
	if (candles.length < period + 1) return out;
	let atr = 0;
	for (let i = 1; i <= period; i++) atr += trueRange(candles, i);
	atr /= period;
	out[period] = atr;
	for (let i = period + 1; i < candles.length; i++) {
		atr = (atr * (period - 1) + trueRange(candles, i)) / period;
		out[i] = atr;
	}
	return out;
}
function trueRange(candles, i) {
	const { high, low } = candles[i];
	const pc = candles[i - 1].close;
	return Math.max(high - low, Math.abs(high - pc), Math.abs(low - pc));
}
function rsiSeries(candles, period = 14) {
	const out = new Array(candles.length).fill(null);
	if (candles.length < period + 1) return out;
	let gain = 0, loss = 0;
	for (let i = 1; i <= period; i++) {
		const d = candles[i].close - candles[i - 1].close;
		if (d > 0) gain += d;
		else loss -= d;
	}
	gain /= period;
	loss /= period;
	out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
	for (let i = period + 1; i < candles.length; i++) {
		const d = candles[i].close - candles[i - 1].close;
		gain = (gain * (period - 1) + Math.max(0, d)) / period;
		loss = (loss * (period - 1) + Math.max(0, -d)) / period;
		out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
	}
	return out;
}
function adxSeries(candles, period = 14) {
	const n = candles.length;
	const adx = new Array(n).fill(null), plusDI = new Array(n).fill(null), minusDI = new Array(n).fill(null);
	if (n < period * 2 + 1) return {
		adx,
		plusDI,
		minusDI
	};
	let tr = 0, pdm = 0, mdm = 0;
	const dm = (i) => {
		const up = candles[i].high - candles[i - 1].high;
		const dn = candles[i - 1].low - candles[i].low;
		return [up > dn && up > 0 ? up : 0, dn > up && dn > 0 ? dn : 0];
	};
	for (let i = 1; i <= period; i++) {
		const [p, m] = dm(i);
		tr += trueRange(candles, i);
		pdm += p;
		mdm += m;
	}
	let dxSum = 0, prevAdx = null;
	for (let i = period; i < n; i++) {
		if (i > period) {
			const [p, m] = dm(i);
			tr = tr - tr / period + trueRange(candles, i);
			pdm = pdm - pdm / period + p;
			mdm = mdm - mdm / period + m;
		}
		const pdi = tr > 0 ? 100 * pdm / tr : 0;
		const mdi = tr > 0 ? 100 * mdm / tr : 0;
		plusDI[i] = pdi;
		minusDI[i] = mdi;
		const dx = pdi + mdi > 0 ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
		if (i < period * 2 - 1) dxSum += dx;
		else if (i === period * 2 - 1) {
			dxSum += dx;
			prevAdx = dxSum / period;
			adx[i] = prevAdx;
		} else {
			prevAdx = (prevAdx * (period - 1) + dx) / period;
			adx[i] = prevAdx;
		}
	}
	return {
		adx,
		plusDI,
		minusDI
	};
}
function bbWidthSeries(candles, period = 20, mult = 2) {
	const out = new Array(candles.length).fill(null);
	for (let i = period - 1; i < candles.length; i++) {
		let mean = 0;
		for (let j = i - period + 1; j <= i; j++) mean += candles[j].close;
		mean /= period;
		let v = 0;
		for (let j = i - period + 1; j <= i; j++) v += (candles[j].close - mean) ** 2;
		out[i] = mean > 0 ? 2 * mult * Math.sqrt(v / period) / mean * 100 : null;
	}
	return out;
}
function percentRank(series, lookback = 120) {
	const vals = [];
	for (let i = series.length - 1; i >= 0 && vals.length < lookback; i--) if (series[i] != null) vals.push(series[i]);
	if (vals.length < 5) return 50;
	const cur = vals[0];
	let below = 0;
	for (const v of vals) if (v < cur) below++;
	return below / vals.length * 100;
}
function highest(candles, from, to, key = "high") {
	let m = -1e400;
	for (let i = Math.max(0, from); i <= Math.min(candles.length - 1, to); i++) m = Math.max(m, candles[i][key]);
	return m;
}
function lowest(candles, from, to, key = "low") {
	let m = 1e400;
	for (let i = Math.max(0, from); i <= Math.min(candles.length - 1, to); i++) m = Math.min(m, candles[i][key]);
	return m;
}
var last = (arr) => arr[arr.length - 1];
// src/desk/engine/rebound.js
var FOUR = 144e5;
var DAY$5 = 6 * FOUR;
function washedOut(rsi, weekly) {
	return Number.isFinite(rsi) && rsi <= 35 && Number.isFinite(weekly) && weekly <= -5;
}
function needsBounceScan(days) {
	const rs = rsiSeries(days, 14);
	return [-1, -2].some((i) => washedOut(rs.at(i), (days.at(i)?.close / days.at(i - 7)?.close - 1) * 100));
}
function rebound(days, bars, now) {
	const end = Math.floor(now / FOUR) * FOUR;
	const closed = bars?.filter((b) => b.time + FOUR <= end).slice(-10);
	if (!closed?.length || closed.at(-1).time !== end - 144e5) return null;
	const rs = rsiSeries(days, 14);
	for (let i = closed.length - 1; i >= Math.max(6, closed.length - 4); i--) {
		const b = closed[i], prior = closed.slice(i - 6, i);
		const j = days.findLastIndex((d) => d.time + DAY$5 <= b.time);
		if (j < 14 || days[j].time + DAY$5 !== Math.floor(b.time / DAY$5) * DAY$5 || !washedOut(rs[j], (days[j].close / days[j - 7].close - 1) * 100)) continue;
		if (days.slice(j - 14, j + 1).some((d, k) => d.time !== days[j].time - (14 - k) * DAY$5 || !(d.close > 0))) continue;
		if (!closed.slice(i - 6).every((c, k) => c.time === b.time + (k - 6) * 144e5 && c.volume > 0 && c.low > 0 && c.low <= Math.min(c.open, c.close) && c.high >= Math.max(c.open, c.close))) continue;
		const floor = Math.min(...prior.map((c) => c.low));
		const avg = prior.reduce((sum, c) => sum + c.volume, 0) / prior.length;
		if (b.low > floor || b.close <= b.open || b.close <= prior.at(-1).close || b.close - b.low < .67 * (b.high - b.low) || b.volume < .7 * avg) continue;
		const later = closed.slice(i + 1);
		if (later.some((c) => c.low <= b.low)) continue;
		const follow = later.find((c) => c.close > b.high);
		if (!follow && later.length === 3) continue;
		return {
			time: b.time + FOUR,
			low: b.low,
			high: b.high,
			price: b.close,
			rsi: rs[j],
			confirmed: follow ? follow.time + FOUR : null,
			expires: b.time + 5 * FOUR
		};
	}
	return null;
}
// src/desk/engine/reversalPlan.js
function bitcoinBounce(btc, time) {
	const i = btc.findIndex((b) => b.time === time - FOUR);
	if (i < 18 || btc[i - 18].time !== time - 2736e5) return null;
	const b = btc[i];
	if (!(b.close > 0 && b.open > 0 && btc[i - 18].close > 0)) return null;
	return b.close <= .95 * btc[i - 18].close && b.close > b.open;
}
function reversalPlan(flag, bars, now, factor = 2) {
	if (flag.market == null) return { state: "Missing Bitcoin history" };
	if (!flag.market) return { state: "Bitcoin filter failed" };
	if (now < flag.time + 144e5) return { state: "Awaiting next close" };
	const after = bars.filter((b) => b.time >= flag.time && b.time + 144e5 <= now).slice(0, 18);
	if (!after.length || !after.every((b, i) => b.time === flag.time + i * 144e5 && b.low > 0 && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close))) return { state: "Missing candles" };
	if (after[0].low <= flag.low || after[0].close <= flag.high) return { state: "No confirmation" };
	if (!after[1]) return { state: "Confirmed · awaiting entry bar" };
	const entry = after[1].open, stop = flag.low;
	if (entry <= stop) return { state: "Gap below stop" };
	const target = entry + factor * (entry - stop);
	const plan = {
		entry,
		stop,
		target,
		entered: flag.time + FOUR,
		deadline: flag.time + 18 * FOUR
	};
	for (let j = 1; j < after.length; j++) {
		const b = after[j];
		const reason = b.low <= stop ? "stop" : b.high >= target ? "target" : j === 17 ? "time" : null;
		if (!reason) continue;
		const exit = reason === "stop" ? Math.min(stop, b.open) : reason === "target" ? target : b.close;
		return {
			...plan,
			exit,
			reason,
			state: "Simulated " + reason + " exit",
			held: j,
			net: 100 * (exit * .999 * .991 / (entry * 1.001 * 1.009) - 1)
		};
	}
	return {
		...plan,
		state: "Simulated position"
	};
}
// src/desk/engine/review.js
function reviewSignals(history = [], groups, prices, now, holds) {
	const rows = history.map((row) => ({ ...row }));
	const seen = new Set(rows.map((r) => r.key));
	for (const g of groups) {
		if (holds.all || holds.groups?.[g.id]) continue;
		for (const row of rows) {
			if (row.group !== g.id || row.change != null || holds.syms?.[row.sym]) continue;
			const future = g.reads[row.sym]?.d1.window.filter((b) => b.time > row.time);
			if (future?.length >= 7 && future[0].time - row.time < 6048e5) row.change = (future[6].close / row.price - 1) * 100;
		}
		for (const s of g.scouts) {
			if (s.held || holds.syms?.[s.sym] || !(prices[s.sym] > 0)) continue;
			const a = g.analyses.find((x) => x.sym === s.sym);
			if (a?.sizeUsd || a?.waiting || a?.dir < 0 || !a && s.setup !== "reclaim") continue;
			const key = [
				g.id,
				s.sym,
				g.reads[s.sym].d1.bar.time
			].join("/");
			if (seen.has(key)) continue;
			seen.add(key);
			rows.unshift({
				key,
				group: g.id,
				sym: s.sym,
				time: now,
				price: prices[s.sym],
				reason: a?.note ?? a?.summary ?? s.reason,
				change: null
			});
		}
	}
	return rows.slice(0, 300);
}
// src/desk/engine/budget.js
var LIMITS = {
	riskPerTradePct: 1.15,
	normalRiskPct: 1,
	maxPositionPct: 20,
	maxPositions: null,
	maxPerSector: null,
	maxNewTradesPerDay: null,
	maxInvestedPct: null,
	maxOpenRiskPct: null
};
var CASH_USE = .98;
function budget({ equity, cash, invested = 0, openRisk = 0, entry, stop, costs, rules = LIMITS, multiplier = 1, cap = rules.maxPositionPct }) {
	if (![
		equity,
		cash,
		invested,
		openRisk,
		entry,
		stop,
		costs,
		multiplier,
		cap
	].every(Number.isFinite) || Math.min(entry, stop, equity, cash, multiplier, cap) <= 0 || entry === stop || Math.min(invested, openRisk, costs) < 0) return 0;
	const loss = Math.abs(entry - stop) / entry + costs;
	let risk = equity * rules.riskPerTradePct * multiplier / 100;
	if (rules.maxOpenRiskPct != null) risk = Math.min(risk, equity * rules.maxOpenRiskPct / 100 - openRisk);
	let size = Math.min(risk / loss, equity * Math.min(cap, rules.maxPositionPct) / 100, cash * CASH_USE);
	if (rules.maxInvestedPct != null) size = Math.min(size, equity * rules.maxInvestedPct / 100 - invested);
	return Number.isFinite(size) ? Math.max(0, Math.floor(size * 100) / 100) : 0;
}
function confirmedTrend(d, brief, analysis) {
	return analysis.dir === 1 && brief.allowLong && d.trend === "up" && d.volRatio >= 1.2 && d.ibs >= .65 && d.ret30 > 0 && (brief.fearGreed?.value ?? 50) < 80;
}
var trendMultiplier = (confirmed, rules = LIMITS) => confirmed ? 1 : Math.min(1, (rules.normalRiskPct ?? 1) / rules.riskPerTradePct);
function liveBudget(acct, positions, paper, price, rules = LIMITS) {
	if (!acct.verified || acct.cash > acct.equity || paper.dir !== 1 || !(price > paper.stop)) return 0;
	if (positions.some((p) => p.status === "pending")) return 0;
	return budget({
		equity: acct.equity,
		cash: acct.cash,
		entry: price,
		stop: paper.stop,
		rules,
		costs: paper.asset === "stock" ? .001 : .02,
		multiplier: Math.min(1, paper.meta?.riskMult ?? 1) * trendMultiplier(paper.meta?.confirmed === true, rules)
	});
}
function independent(a, b) {
	if (!a || !b || a.length < 31 || b.length < 31) return false;
	const x = a.slice(-31), y = b.slice(-31);
	let sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
	for (let i = 0; i <= 30; i++) {
		if (x[i].time !== y[i].time || !(x[i].close > 0 && y[i].close > 0)) return false;
		if (!i) continue;
		if (x[i].time - x[i - 1].time !== 864e5) return false;
		const u = x[i].close / x[i - 1].close - 1, v = y[i].close / y[i - 1].close - 1;
		sx += u;
		sy += v;
		xx += u * u;
		yy += v * v;
		xy += u * v;
	}
	const vx = 30 * xx - sx * sx, vy = 30 * yy - sy * sy;
	return vx > 1e-12 && vy > 1e-12 && (30 * xy - sx * sy) / Math.sqrt(vx * vy) < .6;
}
// src/desk/engine/account.js
var DEFAULT_FEES = {
	taker: .009,
	maker: .005,
	slippage: .001
};
var STOCK_FEES = {
	taker: 0,
	maker: 0,
	slippage: 5e-4
};
var DEFAULT_RISK = {
	...LIMITS,
	dailyLossLimitPct: 2
};
var DAY$4 = 864e5;
var dayKey$1 = (t) => (/* @__PURE__ */ new Date(Math.floor(t / DAY$4) * DAY$4)).toISOString().slice(0, 10);
function positionValue(pos, price) {
	return pos.notional + pos.dir * (price - pos.entry) * pos.qty;
}
function equity(acct, prices = {}) {
	let e = acct.cash;
	for (const pos of Object.values(acct.positions)) e += positionValue(pos, prices[pos.sym] ?? pos.lastPrice ?? pos.entry);
	return e;
}
function openRiskUsd(acct) {
	let r = 0;
	for (const pos of Object.values(acct.positions)) {
		const fees = pos.fees ?? DEFAULT_FEES;
		r += Math.max(0, pos.dir * (pos.entry - pos.stop)) * pos.qty + pos.entryFee + pos.qty * pos.stop * (fees.taker + fees.slippage);
	}
	return r;
}
function ensureDay(acct, time, eq) {
	const k = dayKey$1(time);
	if (!acct.days[k]) acct.days[k] = {
		startEquity: eq,
		endEquity: eq,
		newTrades: 0,
		realized: 0
	};
	return acct.days[k];
}
function markDay(acct, time, prices) {
	const eq = equity(acct, prices);
	const d = ensureDay(acct, time, eq);
	d.endEquity = eq;
	for (const pos of Object.values(acct.positions)) if (prices[pos.sym] != null) pos.lastPrice = prices[pos.sym];
	acct.lastUpdate = time;
	return eq;
}
function entryBlock(acct, time, prices, risk = DEFAULT_RISK, sector = null) {
	const eq = equity(acct, prices);
	const d = ensureDay(acct, time, eq);
	if (risk.maxPositions != null && Object.keys(acct.positions).length >= risk.maxPositions) return `Max ${risk.maxPositions} open positions`;
	if (sector && risk.maxPerSector) {
		const inSector = Object.values(acct.positions).filter((p) => (p.sector ?? "crypto") === sector).length;
		if (inSector >= risk.maxPerSector) return `Already ${inSector} open position${inSector === 1 ? "" : "s"} in this sector (max ${risk.maxPerSector})`;
	}
	if (risk.maxNewTradesPerDay != null && d.newTrades >= risk.maxNewTradesPerDay) return `Daily limit of ${risk.maxNewTradesPerDay} new trades reached`;
	const dayPnlPct = (eq - d.startEquity) / d.startEquity * 100;
	if (dayPnlPct <= -risk.dailyLossLimitPct) d.halted = true;
	if (d.halted) return `Daily loss limit hit (${dayPnlPct.toFixed(1)}%) — standing down until tomorrow`;
	if (risk.maxOpenRiskPct != null && openRiskUsd(acct) / eq * 100 >= risk.maxOpenRiskPct) return `Open risk already at ${risk.maxOpenRiskPct}% of equity`;
	return null;
}
function openPosition(acct, plan, time, fees = DEFAULT_FEES) {
	if (acct.positions[plan.sym] || !Number.isFinite(plan.sizeUsd) || plan.sizeUsd < 10) return null;
	const fill = plan.entry * (1 + plan.dir * fees.slippage);
	const fee = plan.sizeUsd * fees.taker;
	if (acct.cash < plan.sizeUsd + fee) return null;
	const pos = {
		id: `${plan.sym}-${time}`,
		sym: plan.sym,
		dir: plan.dir,
		qty: plan.sizeUsd / fill,
		entry: fill,
		notional: plan.sizeUsd,
		entryTime: time,
		entryFee: fee,
		stop: plan.stop,
		initialStop: plan.stop,
		target: plan.target ?? null,
		trailAtr: plan.trailAtr ?? null,
		breakevenR: plan.breakevenR ?? null,
		extreme: fill,
		exitPlan: plan.exitPlan ?? null,
		lastPrice: fill,
		meta: plan.meta ?? {},
		asset: plan.asset ?? "crypto",
		sector: plan.sector ?? "crypto",
		fees
	};
	acct.cash -= plan.sizeUsd + fee;
	acct.positions[plan.sym] = pos;
	const d = ensureDay(acct, time, equity(acct) + fee);
	d.newTrades += 1;
	return pos;
}
function closePosition(acct, sym, price, reason, time, feeRate) {
	const pos = acct.positions[sym];
	if (!pos) return null;
	feeRate ??= (pos.fees ?? DEFAULT_FEES).taker;
	const gross = pos.dir * (price - pos.entry) * pos.qty;
	const exitFee = pos.qty * price * feeRate;
	const net = gross - pos.entryFee - exitFee;
	acct.cash += pos.notional + gross - exitFee;
	delete acct.positions[sym];
	const riskUsd = Math.abs(pos.entry - pos.initialStop) * pos.qty;
	const trade = {
		id: pos.id,
		sym,
		dir: pos.dir,
		qty: pos.qty,
		entry: pos.entry,
		exit: price,
		entryTime: pos.entryTime,
		exitTime: time,
		notional: pos.notional,
		gross,
		fees: pos.entryFee + exitFee,
		net,
		netPct: net / pos.notional * 100,
		r: riskUsd > 0 ? net / riskUsd : 0,
		reason,
		meta: pos.meta,
		asset: pos.asset ?? "crypto",
		sector: pos.sector ?? "crypto"
	};
	acct.trades.unshift(trade);
	const d = ensureDay(acct, time, equity(acct));
	d.realized += net;
	return trade;
}
function stepPosition(acct, sym, candle, atr, fees = DEFAULT_FEES) {
	const pos = acct.positions[sym];
	if (!pos) return null;
	fees = pos.fees ?? fees;
	const { dir } = pos;
	if (dir > 0 ? candle.low <= pos.stop : candle.high >= pos.stop) return closePosition(acct, sym, ((dir > 0 ? candle.open < pos.stop : candle.open > pos.stop) ? candle.open : pos.stop) * (1 - dir * fees.slippage), pos.stop !== pos.initialStop ? "Trailing stop" : "Stop loss", candle.time, fees.taker);
	if (pos.target != null) {
		if (dir > 0 ? candle.high >= pos.target : candle.low <= pos.target) return closePosition(acct, sym, pos.target, "Target reached", candle.time, fees.maker);
	}
	pos.extreme = dir > 0 ? Math.max(pos.extreme, candle.high) : Math.min(pos.extreme, candle.low);
	if (pos.breakevenR) {
		const risk = Math.abs(pos.entry - pos.initialStop);
		if ((dir > 0 ? pos.extreme >= pos.entry + pos.breakevenR * risk : pos.extreme <= pos.entry - pos.breakevenR * risk) && (dir > 0 ? pos.stop < pos.entry : pos.stop > pos.entry)) pos.stop = pos.entry;
	}
	if (pos.trailAtr && atr) {
		const trail = pos.extreme - dir * pos.trailAtr * atr;
		if (dir > 0 ? trail > pos.stop : trail < pos.stop) pos.stop = trail;
	}
	pos.lastPrice = candle.close;
	return null;
}
// src/lib/coinbaseMarket.js
var ADVANCED = "https://api.coinbase.com/api/v3/brokerage/market";
var EXCHANGE = "https://api.exchange.coinbase.com";
var MAX_CONCURRENT = 2;
var MIN_GAP_MS = 160;
var TIMEOUT_MS$1 = 12e3;
var PAGE = 300;
var HOUR$1 = 36e5;
var TF_MS = {
	"1H": HOUR$1,
	"4H": 4 * HOUR$1,
	"1D": 24 * HOUR$1,
	"1W": 168 * HOUR$1
};
var ADV_GRAN = {
	"1H": "ONE_HOUR",
	"4H": "FOUR_HOUR",
	"1D": "ONE_DAY"
};
var EXCH_GRAN = {
	"1H": 3600,
	"1D": 86400
};
var CACHE_MS = {
	"1H": 6e4,
	"4H": 12e4,
	"1D": 12e4,
	"1W": 6e5,
	prices: 45e3
};
var MarketError = class extends Error {
	constructor(kind, message, status = null) {
		super(message);
		this.kind = kind;
		this.status = status;
	}
};
function explainMarketError(err) {
	const kind = err?.kind;
	if (kind === "rate-limit") return "Coinbase is limiting requests from this browser (HTTP 429). The site paused and will retry by itself.";
	if (kind === "paused") return err.message;
	if (kind === "blocked") return "The browser got no answer from Coinbase (api.coinbase.com). Common causes: an ad or tracker blocker or a privacy setting blocking Coinbase, a VPN or network filter, or Coinbase briefly refusing this connection after too many requests. The site retries by itself.";
	if (kind === "timeout") return "Coinbase took too long to answer. The site retries by itself.";
	if (kind === "not-listed") return err.message;
	if (kind === "http") return `Coinbase answered with an error (HTTP ${err.status}).`;
	return String(err?.message ?? err ?? "Unknown error");
}
var health = {
	lastOk: null,
	lastError: null,
	pausedUntil: 0,
	source: null
};
var listeners$2 = /* @__PURE__ */ new Set();
function marketHealth() {
	return { ...health };
}
function emit$2() {
	const h = marketHealth();
	for (const fn of listeners$2) try {
		fn(h);
	} catch {}
}
var queue = [];
var active = 0;
var lastStart = 0;
var pumpTimer = null;
function pump() {
	pumpTimer = null;
	while (queue.length && active < MAX_CONCURRENT) {
		const wait = lastStart + MIN_GAP_MS - Date.now();
		if (wait > 0) {
			pumpTimer = setTimeout(pump, wait);
			return;
		}
		const job = queue.shift();
		active++;
		lastStart = Date.now();
		job.run().then(job.resolve, job.reject).finally(() => {
			active--;
			if (!pumpTimer) pump();
		});
	}
}
function schedule(run) {
	return new Promise((resolve, reject) => {
		queue.push({
			run,
			resolve,
			reject
		});
		if (!pumpTimer) pump();
	});
}
var sleep$2 = (ms) => new Promise((r) => setTimeout(r, ms));
async function rawGet(url) {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS$1);
	try {
		return await readResponse(url, ctl.signal);
	} catch (e) {
		if (e instanceof MarketError) throw e;
		if (e?.name === "AbortError") throw new MarketError("timeout", "Coinbase took too long to answer");
		throw new MarketError("blocked", "No answer from Coinbase");
	} finally {
		clearTimeout(timer);
	}
}
async function nativeGet(url, signal) {
	const aborted = new Promise((_, reject) => {
		signal?.addEventListener("abort", () => reject(Object.assign(/* @__PURE__ */ new Error("aborted"), { name: "AbortError" })), { once: true });
	});
	const r = await Promise.race([nativeRequest(url, { timeoutMs: TIMEOUT_MS$1 }), aborted]);
	return {
		status: r.status,
		ok: r.ok,
		headers: { get: (name) => r.headers[String(name).toLowerCase()] ?? null },
		text: async () => r.text
	};
}
async function readResponse(url, signal) {
	const res = await nativeGet(url, signal);
	if (res.status === 429) {
		const retryAfter = Number(res.headers.get("retry-after"));
		throw Object.assign(new MarketError("rate-limit", "Coinbase is limiting requests", 429), { retryAfterMs: retryAfter > 0 ? retryAfter * 1e3 : null });
	}
	if (!res.ok) {
		let detail = "";
		try {
			detail = (await res.text()).slice(0, 200);
		} catch (e) {
			if (e?.name === "AbortError") throw e;
		}
		if (res.status === 404 || /not.?found|NotFound|invalid product/i.test(detail)) throw new MarketError("not-listed", "Not listed on Coinbase", res.status);
		throw new MarketError("http", `HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
	}
	const text = await res.text();
	try {
		return JSON.parse(text);
	} catch {
		throw new MarketError("bad-data", "Coinbase sent an unreadable answer");
	}
}
var hosts = {};
var hostState = (url) => hosts[new URL(url).hostname] ??= {
	pausedUntil: 0,
	strikes: 0,
	failStreak: 0,
	trips: 0,
	downUntil: 0,
	lastErr: null
};
var RETRYABLE = /* @__PURE__ */ new Set([
	"rate-limit",
	"blocked",
	"timeout"
]);
function refreshPause() {
	health.pausedUntil = Math.max(0, ...Object.values(hosts).map((h) => Math.max(h.pausedUntil, h.downUntil)));
}
function noteFailure(h, err) {
	const now = Date.now();
	if (err.kind === "rate-limit") {
		h.strikes++;
		h.pausedUntil = now + (err.retryAfterMs ?? Math.min(6e4, 5e3 * 2 ** (h.strikes - 1)));
	} else if (err.kind === "blocked" || err.kind === "timeout") {
		h.failStreak++;
		if (h.failStreak >= 3) {
			h.downUntil = now + Math.min(3e5, 3e4 * 2 ** h.trips);
			h.trips++;
			h.failStreak = 0;
		}
	}
	if (err.kind !== "not-listed") {
		h.lastErr = err;
		health.lastError = {
			kind: err.kind,
			message: explainMarketError(err),
			at: now
		};
	}
	refreshPause();
	emit$2();
}
function noteSuccess(h, source) {
	h.strikes = 0;
	h.failStreak = 0;
	h.trips = 0;
	h.downUntil = 0;
	health.lastOk = Date.now();
	health.source = source;
	refreshPause();
	emit$2();
}
async function getJson$1(url, source, attempts = 2) {
	const h = hostState(url);
	let lastErr = null;
	for (let i = 0; i < attempts; i++) {
		const now = Date.now();
		if (h.downUntil > now) throw lastErr ?? h.lastErr ?? new MarketError("blocked", "No answer from Coinbase");
		if (h.pausedUntil > now) {
			if (h.pausedUntil - now > 2e4) throw lastErr ?? h.lastErr ?? new MarketError("rate-limit", "Coinbase is limiting requests", 429);
			await sleep$2(h.pausedUntil - now);
		}
		try {
			const json = await schedule(() => rawGet(url));
			noteSuccess(h, source);
			return json;
		} catch (e) {
			const err = e instanceof MarketError ? e : new MarketError("blocked", String(e?.message ?? e));
			noteFailure(h, err);
			lastErr = err;
			if (!RETRYABLE.has(err.kind) || i === attempts - 1) break;
			if (err.kind !== "rate-limit") await sleep$2(500 * 2 ** i + Math.random() * 300);
		}
	}
	throw lastErr;
}
var memo = /* @__PURE__ */ new Map();
function cached(key, ttlMs, load) {
	const hit = memo.get(key);
	if (hit?.promise) return hit.promise;
	if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.value);
	const promise = load().then((value) => {
		memo.set(key, {
			at: Date.now(),
			value
		});
		return value;
	}, (err) => {
		if (hit && !hit.promise) memo.set(key, hit);
		else memo.delete(key);
		throw err;
	});
	memo.set(key, {
		promise,
		at: hit?.at,
		value: hit?.value
	});
	return promise;
}
var toRow = (time, open, high, low, close, volume) => ({
	time,
	open: +open,
	high: +high,
	low: +low,
	close: +close,
	volume: +volume
});
function finish$1(byTime, symbol) {
	const out = [...byTime.values()].sort((a, b) => a.time - b.time).filter((c) => c.close > 0);
	if (out.length < 30) throw new MarketError("bad-data", `${symbol}: Coinbase returned too little history`);
	return out;
}
async function advancedCandles(symbol, tf, bars) {
	const secs = TF_MS[tf] / 1e3;
	const byTime = /* @__PURE__ */ new Map();
	let end = Math.floor(Date.now() / 1e3);
	for (let left = bars; left > 0; left -= PAGE) {
		const n = Math.min(PAGE, left);
		const start = end - secs * (n - 1);
		const page = (await getJson$1(`${ADVANCED}/products/${symbol}-USD/candles?start=${start}&end=${end}&granularity=${ADV_GRAN[tf]}&limit=${n}`, "Coinbase", 3)).candles ?? [];
		for (const k of page) {
			const t = Number(k.start) * 1e3;
			byTime.set(t, toRow(t, k.open, k.high, k.low, k.close, k.volume));
		}
		if (page.length < n / 2) break;
		end = start - secs;
	}
	return finish$1(byTime, symbol);
}
async function exchangeCandles(symbol, tf, bars) {
	const base = tf === "4H" ? "1H" : tf;
	const want = tf === "4H" ? Math.min(bars, 150) * 4 : bars;
	const secs = TF_MS[base] / 1e3;
	const byTime = /* @__PURE__ */ new Map();
	let end = Math.floor(Date.now() / 1e3);
	for (let left = want; left > 0; left -= PAGE) {
		const n = Math.min(PAGE, left);
		const start = end - secs * (n - 1);
		const iso = (s) => (/* @__PURE__ */ new Date(s * 1e3)).toISOString();
		const rows = await getJson$1(`${EXCHANGE}/products/${symbol}-USD/candles?granularity=${EXCH_GRAN[base]}&start=${iso(start)}&end=${iso(end)}`, "Coinbase Exchange");
		if (!Array.isArray(rows)) throw new MarketError("bad-data", "Unexpected answer from Coinbase Exchange");
		for (const [t, low, high, open, close, volume] of rows) byTime.set(t * 1e3, toRow(t * 1e3, open, high, low, close, volume));
		if (rows.length < n / 2) break;
		end = start - secs;
	}
	const hourly = finish$1(byTime, symbol);
	return tf === "4H" ? aggregate(hourly, TF_MS["4H"]) : hourly;
}
function aggregate(candles, ms, offset = 0) {
	const out = [];
	for (const c of candles) {
		const bucket = Math.floor((c.time - offset) / ms) * ms + offset;
		const last = out[out.length - 1];
		if (last && last.time === bucket) {
			last.high = Math.max(last.high, c.high);
			last.low = Math.min(last.low, c.low);
			last.close = c.close;
			last.volume += c.volume;
		} else out.push({
			...c,
			time: bucket
		});
	}
	return out;
}
var MONDAY_OFFSET = 4 * TF_MS["1D"];
var stamp = (arr, at) => Object.defineProperty(arr, "fetchedAt", {
	value: at,
	enumerable: false
});
function getCandles(symbol, tf, bars = 300) {
	return cached(`${symbol}|${tf}|${bars}`, CACHE_MS[tf], async () => {
		const at = Date.now();
		if (tf === "1W") {
			const daily = await getCandles(symbol, "1D", Math.min(350, bars * 7));
			return stamp(aggregate(daily, TF_MS["1W"], MONDAY_OFFSET).slice(-bars), daily.fetchedAt ?? at);
		}
		try {
			return stamp(await advancedCandles(symbol, tf, bars), at);
		} catch (e) {
			if (e.kind === "not-listed") throw new MarketError("not-listed", `${symbol} is not listed on Coinbase`, e.status);
			try {
				return stamp(await exchangeCandles(symbol, tf, bars), at);
			} catch (e2) {
				if (e2?.kind === "not-listed") throw new MarketError("not-listed", `${symbol} is not listed on Coinbase`, e2.status);
				throw e;
			}
		}
	});
}
function getPrices(symbols) {
	const ids = [...new Set(symbols)].sort();
	return cached(`prices|${ids.join(",")}`, CACHE_MS.prices, async () => {
		const json = await getJson$1(`${ADVANCED}/products?${ids.map((s) => `product_ids=${encodeURIComponent(`${s}-USD`)}`).join("&")}`, "Coinbase");
		const out = {};
		for (const p of json.products ?? []) {
			const sym = String(p.product_id ?? "").replace(/-USD$/, "");
			const price = Number(p.price);
			if (ids.includes(sym) && price > 0) out[sym] = price;
		}
		return out;
	});
}
// src/desk/chart/lines.js
function findPivots(candles, left = 3, right = 3) {
	const out = [];
	for (let i = left; i < candles.length - right; i++) {
		const h = candles[i].high, l = candles[i].low;
		let isH = true, isL = true;
		for (let j = i - left; j <= i + right && (isH || isL); j++) {
			if (j === i) continue;
			if (candles[j].high > h || j < i && candles[j].high === h) isH = false;
			if (candles[j].low < l || j < i && candles[j].low === l) isL = false;
		}
		if (isH) out.push({
			i,
			time: candles[i].time,
			price: h,
			type: "H"
		});
		if (isL) out.push({
			i,
			time: candles[i].time,
			price: l,
			type: "L"
		});
	}
	return out;
}
function zigzag(pivots) {
	const out = [];
	for (const p of pivots) {
		const prev = out[out.length - 1];
		if (prev && prev.type === p.type) {
			if (p.type === "H" ? p.price > prev.price : p.price < prev.price) out[out.length - 1] = p;
		} else out.push(p);
	}
	return out;
}
function marketStructure(pivots) {
	const zz = zigzag(pivots);
	const highs = zz.filter((p) => p.type === "H");
	const lows = zz.filter((p) => p.type === "L");
	if (highs.length < 2 || lows.length < 2) return {
		trend: "unknown",
		highs,
		lows
	};
	const [h1, h2] = highs.slice(-2);
	const [l1, l2] = lows.slice(-2);
	const hh = h2.price > h1.price, hl = l2.price > l1.price;
	let trend = "range";
	if (hh && hl) trend = "up";
	else if (!hh && !hl) trend = "down";
	return {
		trend,
		hh,
		hl,
		lastHigh: h2,
		prevHigh: h1,
		lastLow: l2,
		prevLow: l1,
		highs,
		lows
	};
}
function findLevels(candles, pivots, tol, { minTouches = 2, recentBars = 60 } = {}) {
	const sorted = [...pivots].sort((a, b) => a.price - b.price);
	const clusters = [];
	for (const p of sorted) {
		const c = clusters[clusters.length - 1];
		if (c && p.price - c.sum / c.pivots.length <= tol) {
			c.pivots.push(p);
			c.sum += p.price;
		} else clusters.push({
			pivots: [p],
			sum: p.price
		});
	}
	const lastIdx = candles.length - 1;
	return clusters.map((c) => {
		const prices = c.pivots.map((p) => p.price);
		const highs = c.pivots.filter((p) => p.type === "H").length;
		const lows = c.pivots.length - highs;
		const lastTouch = Math.max(...c.pivots.map((p) => p.i));
		const touches = c.pivots.length;
		const strength = touches + (highs > 0 && lows > 0 ? 1 : 0) + (lastIdx - lastTouch <= recentBars ? .5 : 0);
		return {
			price: c.sum / touches,
			lo: Math.min(...prices),
			hi: Math.max(...prices),
			touches,
			highs,
			lows,
			roleReversal: highs > 0 && lows > 0,
			firstTouch: Math.min(...c.pivots.map((p) => p.i)),
			lastTouch,
			firstTime: Math.min(...c.pivots.map((p) => p.time)),
			strength
		};
	}).filter((z) => z.touches >= minTouches).sort((a, b) => a.price - b.price);
}
function fitTrendline(candles, pivots, kind, tol, { maxPivots = 8, minSpan = 10, breakTolMult = 1, maxSlopePctPerBar = 1.5 } = {}) {
	const type = kind === "support" ? "L" : "H";
	const pts = pivots.filter((p) => p.type === type).slice(-maxPivots);
	const n = candles.length;
	if (pts.length < 2 || n < minSpan + 2) return null;
	const lastIdx = n - 1;
	const tolLog = tol / candles[lastIdx].close;
	const sign = kind === "support" ? 1 : -1;
	let best = null;
	for (let x = 0; x < pts.length - 1; x++) for (let y = x + 1; y < pts.length; y++) {
		const a = pts[x], b = pts[y];
		const span = b.i - a.i;
		if (span < minSpan) continue;
		const la = Math.log(a.price);
		const slope = (Math.log(b.price) - la) / span;
		if (Math.abs(slope) * 100 > maxSlopePctPerBar) continue;
		const at = (i) => la + slope * (i - a.i);
		let valid = true;
		for (let i = a.i + 1; i < b.i; i++) if (sign * (Math.log(candles[i].close) - at(i)) < -tolLog * breakTolMult) {
			valid = false;
			break;
		}
		if (!valid) continue;
		let brokenAt = null;
		for (let i = b.i + 1; i <= lastIdx; i++) if (sign * (Math.log(candles[i].close) - at(i)) < -tolLog * breakTolMult) {
			brokenAt = i;
			break;
		}
		const touching = pts.filter((p) => Math.abs(Math.log(p.price) - at(p.i)) <= tolLog);
		const touches = touching.length;
		const lastTouch = Math.max(...touching.map((p) => p.i));
		const score = touches * 2 + Math.min((lastIdx - a.i) / 40, 2.5) + (lastIdx - lastTouch <= 30 ? 1 : 0) - (brokenAt != null && lastIdx - brokenAt > 6 ? 3 : 0);
		if (!best || score > best.score) best = {
			kind,
			a,
			b,
			slope,
			touches,
			lastTouch,
			brokenAt,
			score,
			slopePctPerBar: slope * 100,
			valueAt: (i) => Math.exp(at(i)),
			valueNow: Math.exp(at(lastIdx))
		};
	}
	return best;
}
function classifyShape(support, resistance, flatPctPerBar = .04) {
	if (!support || !resistance) return null;
	const s = support.slopePctPerBar, r = resistance.slopePctPerBar;
	const flat = (v) => Math.abs(v) <= flatPctPerBar;
	if (flat(s) && flat(r)) return {
		name: "Range (box)",
		bias: "neutral"
	};
	if (flat(r) && s > flatPctPerBar) return {
		name: "Ascending triangle",
		bias: "bullish"
	};
	if (flat(s) && r < -flatPctPerBar) return {
		name: "Descending triangle",
		bias: "bearish"
	};
	if (s > 0 && r > 0) return s > r * 1.5 ? {
		name: "Rising wedge",
		bias: "bearish"
	} : {
		name: "Rising channel",
		bias: "bullish"
	};
	if (s < 0 && r < 0) return r < s * 1.5 ? {
		name: "Falling wedge",
		bias: "bullish"
	} : {
		name: "Falling channel",
		bias: "bearish"
	};
	if (s > 0 && r < 0) return {
		name: "Symmetrical triangle",
		bias: "neutral"
	};
	return {
		name: "Broadening",
		bias: "neutral"
	};
}
function nearestBelow(levels, price) {
	let best = null;
	for (const z of levels) if (z.price < price && (!best || z.price > best.price)) best = z;
	return best;
}
function nearestAbove(levels, price) {
	let best = null;
	for (const z of levels) if (z.price > price && (!best || z.price < best.price)) best = z;
	return best;
}
// src/utils/indicators.js
function calcEMA(data, period) {
	if (data.length < period) return [];
	const k = 2 / (period + 1);
	let ema = data.slice(0, period).reduce((s, v) => s + v, 0) / period;
	const emas = [ema];
	for (let i = period; i < data.length; i++) {
		ema = data[i] * k + ema * (1 - k);
		emas.push(ema);
	}
	return emas;
}
function calcMACD(candles, fast = 12, slow = 26, signal = 9) {
	if (candles.length < slow + signal + 1) return null;
	const closes = candles.map((c) => c.close);
	const fastEMA = calcEMA(closes, fast);
	const slowEMA = calcEMA(closes, slow);
	const offset = slow - fast;
	const macdLine = slowEMA.map((s, i) => fastEMA[i + offset] - s);
	if (macdLine.length < signal) return null;
	const signalLine = calcEMA(macdLine, signal);
	const macdOffset = macdLine.length - signalLine.length;
	let isBullishCrossover = false;
	for (let i = Math.max(1, signalLine.length - 3); i < signalLine.length; i++) {
		const prevM = macdLine[i - 1 + macdOffset];
		const currM = macdLine[i + macdOffset];
		const prevS = signalLine[i - 1];
		const currS = signalLine[i];
		if (prevM < prevS && currM >= currS) {
			isBullishCrossover = true;
			break;
		}
	}
	const lastMACD = macdLine[macdLine.length - 1];
	const lastSignal = signalLine[signalLine.length - 1];
	const lastHist = lastMACD - lastSignal;
	const prevHist = signalLine.length >= 2 ? macdLine[macdLine.length - 2] - signalLine[signalLine.length - 2] : lastHist;
	return {
		macd: lastMACD,
		signal: lastSignal,
		histogram: lastHist,
		status: lastMACD > lastSignal ? "bullish" : lastMACD < lastSignal ? "bearish" : "neutral",
		isBullishCrossover,
		isHistogramRising: lastHist > prevHist
	};
}
function readChart(d1, h4 = null, { rangeDays = 20, exitDays = 10 } = {}) {
	if (!d1 || d1.length < 60) return null;
	const n = d1.length;
	const bar = d1[n - 1];
	const closes = d1.map((c) => c.close);
	const close = bar.close;
	const atr = last(atrSeries(d1, 20));
	const ema20 = last(emaSeries(closes, 20));
	const ema50 = last(emaSeries(closes, 50));
	const sma200S = smaSeries(closes, 200);
	const sma200 = last(sma200S);
	const sma200Prev = sma200S[n - 23] ?? null;
	const sma150 = last(smaSeries(closes, 150));
	const sma50 = last(smaSeries(closes, 50));
	const rsiS = rsiSeries(d1, 14);
	const adxS = adxSeries(d1, 14);
	const bbw = bbWidthSeries(d1, 20, 2);
	const rangeHigh = highest(d1, n - 1 - rangeDays, n - 2);
	const rangeLow = lowest(d1, n - 1 - rangeDays, n - 2);
	const exitLow = lowest(d1, n - exitDays, n - 1);
	const exitHigh = highest(d1, n - exitDays, n - 1);
	const exitLowPrev = lowest(d1, n - 1 - exitDays, n - 2);
	const exitHighPrev = highest(d1, n - 1 - exitDays, n - 2);
	const yearBars = Math.min(n, 252);
	const high52 = highest(d1, n - yearBars, n - 1);
	const high52Prev = highest(d1, n - 1 - yearBars, n - 2);
	const low50 = lowest(d1, n - 1 - rangeDays, n - 2, "low");
	const low52 = lowest(d1, n - yearBars, n - 1, "low");
	let volAvg = 0;
	for (let i = n - 21; i < n - 1; i++) volAvg += d1[i].volume;
	volAvg /= 20;
	const w = d1.slice(-150);
	const pivots = findPivots(w, 2, 2);
	const tol = Math.max(.5 * atr, .01 * close);
	const levels = findLevels(w, pivots, tol);
	const support = fitTrendline(w, pivots, "support", .35 * atr, {
		minSpan: 7,
		maxSlopePctPerBar: 4
	});
	const resistance = fitTrendline(w, pivots, "resistance", .35 * atr, {
		minSpan: 7,
		maxSlopePctPerBar: 4
	});
	const structure = marketStructure(pivots);
	let trend = "flat";
	if (close > ema50 && ema20 > ema50) trend = "up";
	else if (close < ema50 && ema20 < ema50) trend = "down";
	const ret = (bars) => n > bars ? (close / closes[n - 1 - bars] - 1) * 100 : null;
	const sma5 = last(smaSeries(closes, 5));
	const sma20 = last(smaSeries(closes, 20));
	const reg20 = regressionChannel(closes, 20);
	const rsi2 = last(rsiSeries(d1, 2));
	const rsi14Prev = rsiS[n - 2] ?? null;
	const volAvgOk = volAvg > 0;
	const read = {
		price: close,
		time: bar.time,
		d1: {
			bar,
			prevClose: closes[n - 2],
			atr,
			atrPct: atr / close * 100,
			ema20,
			ema50,
			sma200,
			sma200Prev,
			sma150,
			sma50,
			trend,
			high52,
			low52,
			high52Prev,
			low50,
			rangeDays,
			exitDays,
			rsi: last(rsiS),
			adx: last(adxS.adx),
			adxPrev: adxS.adx[n - 4],
			macd: calcMACD(d1),
			bbwRankBefore: percentRank(bbw.slice(0, -1), 120),
			volRatio: volAvg > 0 ? bar.volume / volAvg : 0,
			rangeHigh,
			rangeLow,
			exitLow,
			exitHigh,
			exitLowPrev,
			exitHighPrev,
			pivots,
			levels,
			support,
			resistance,
			structure,
			shape: classifyShape(support, resistance, .15),
			window: w,
			offset: n - w.length,
			tol,
			ret7: ret(7),
			ret30: ret(30),
			ret3: ret(3),
			ret20: ret(20),
			ret60: ret(60),
			ret90: ret(90),
			sma5,
			sma20,
			rsi2,
			rsi14Prev,
			reg20Mid: reg20?.fit ?? null,
			reg20Se: reg20?.se ?? null,
			reg20Slope: reg20?.slope ?? null,
			regZ20: reg20 && reg20.se > 0 ? (close - reg20.fit) / reg20.se : null,
			mayer: sma200 ? close / sma200 : null,
			drawdown52: high52 > 0 ? (close / high52 - 1) * 100 : null,
			ibs: bar.high > bar.low ? (close - bar.low) / (bar.high - bar.low) : .5,
			lowerWick: bar.high > bar.low ? (Math.min(bar.open, close) - bar.low) / (bar.high - bar.low) : 0,
			volRatioOk: volAvgOk
		},
		h4: null
	};
	if (h4 && h4.length >= 120) {
		const m = h4.length;
		const hc = h4.map((c) => c.close);
		const atr4 = last(atrSeries(h4, 14));
		const w4 = h4.slice(-240);
		const piv4 = findPivots(w4, 3, 3);
		const tol4 = Math.max(.5 * atr4, .004 * last(hc));
		const sup4 = fitTrendline(w4, piv4, "support", .35 * atr4);
		const res4 = fitTrendline(w4, piv4, "resistance", .35 * atr4);
		read.price = last(hc);
		read.time = h4[m - 1].time;
		read.h4 = {
			atr: atr4,
			ema20: last(emaSeries(hc, 20)),
			ema50: last(emaSeries(hc, 50)),
			rsi: last(rsiSeries(h4, 14)),
			pivots: piv4,
			levels: findLevels(w4, piv4, tol4),
			support: sup4,
			resistance: res4,
			structure: marketStructure(piv4),
			shape: classifyShape(sup4, res4),
			window: w4,
			offset: m - w4.length,
			tol: tol4
		};
	}
	return read;
}
function regressionChannel(values, n) {
	if (!values || values.length < n) return null;
	const ys = values.slice(-n);
	const sx = n * (n - 1) / 2, sxx = (n - 1) * n * (2 * n - 1) / 6;
	let sy = 0, sxy = 0, syy = 0;
	ys.forEach((y, j) => {
		sy += y;
		sxy += j * y;
		syy += y * y;
	});
	const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
	const icpt = (sy - slope * sx) / n;
	let ssRes = 0;
	ys.forEach((y, j) => {
		ssRes += (y - (icpt + slope * j)) ** 2;
	});
	const ssTot = syy - sy * sy / n;
	return {
		fit: icpt + slope * (n - 1),
		slope,
		se: Math.sqrt(ssRes / Math.max(1, n - 2)),
		r2: ssTot > 0 ? 1 - ssRes / ssTot : 0
	};
}
function closedOnly(candles, barMs, now) {
	let end = candles.length;
	while (end > 0 && candles[end - 1].time + barMs > now) end--;
	return end === candles.length ? candles : candles.slice(0, end);
}
// src/desk/data/market.js
var TF = {
	"1D": { ms: TF_MS["1D"] },
	"4H": { ms: TF_MS["4H"] }
};
var STORE_KEY$1 = "pp_desk_daily_v1";
var DAY$3 = TF_MS["1D"];
function loadStore() {
	try {
		return JSON.parse(localStorage.getItem(STORE_KEY$1) ?? "null") ?? {};
	} catch {
		return {};
	}
}
function saveStore(store) {
	try {
		localStorage.setItem(STORE_KEY$1, JSON.stringify(store));
	} catch {}
}
var pack$1 = (c) => [
	c.time,
	c.open,
	c.high,
	c.low,
	c.close,
	c.volume
];
var unpack$1 = ([time, open, high, low, close, volume]) => ({
	time,
	open,
	high,
	low,
	close,
	volume
});
var store$1 = null;
var lastTry = {};
var RETRY_MS = 6e5;
var NOT_LISTED_RETRY_MS = 216e5;
async function loadDaily(symbols, now, onProgress) {
	store$1 ??= loadStore();
	const lastClosedStart = Math.floor(now / DAY$3) * DAY$3 - DAY$3;
	const need = symbols.filter((s) => {
		const rows = store$1[s]?.rows;
		const tried = lastTry[s];
		if (tried?.kind === "not-listed" && now - tried.at < NOT_LISTED_RETRY_MS) return false;
		if (!rows?.length) return true;
		if (rows[rows.length - 1][0] >= lastClosedStart) return false;
		return now - Math.max(tried?.at ?? 0, store$1[s].fetchedAt ?? 0) >= RETRY_MS;
	});
	const errors = {}, forming = {};
	let done = 0;
	onProgress?.(0, need.length);
	await Promise.all(need.map(async (sym) => {
		lastTry[sym] = {
			at: now,
			kind: null
		};
		try {
			const all = await getCandles(sym, "1D", 261);
			const closed = closedOnly(all, DAY$3, Math.min(now, all.fetchedAt ?? now));
			if (all.length > closed.length) forming[sym] = all[all.length - 1].close;
			store$1[sym] = {
				fetchedAt: now,
				rows: closed.slice(-260).map(pack$1)
			};
		} catch (e) {
			errors[sym] = e;
			lastTry[sym].kind = e?.kind ?? null;
		} finally {
			onProgress?.(++done, need.length);
		}
	}));
	if (need.length) saveStore(store$1);
	const daily = {}, stale = {};
	for (const sym of symbols) {
		const rows = store$1[sym]?.rows;
		if (!rows?.length) continue;
		daily[sym] = rows.map(unpack$1);
		const lastT = rows[rows.length - 1][0];
		if (lastT < lastClosedStart) stale[sym] = lastT;
	}
	return {
		daily,
		forming,
		stale,
		errors,
		refreshed: need.length - Object.keys(errors).length
	};
}
async function loadPrices(symbols) {
	try {
		return await getPrices(symbols);
	} catch {
		return {};
	}
}
async function load4h(sym) {
	try {
		return await getCandles(sym, "4H", 300);
	} catch {
		return null;
	}
}
// src/desk/data/news.js
var FEEDS = [
	{
		name: "CoinDesk",
		url: "https://www.coindesk.com/arc/outboundfeeds/rss/"
	},
	{
		name: "Cointelegraph",
		url: "https://cointelegraph.com/rss"
	},
	{
		name: "Decrypt",
		url: "https://decrypt.co/feed"
	},
	{
		name: "The Block",
		url: "https://www.theblock.co/rss.xml"
	}
];
async function getJson(url, timeoutMs = 1e4) {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), timeoutMs);
	try {
		const res = await fetch(url, { signal: ctl.signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.json();
	} finally {
		clearTimeout(timer);
	}
}
function safeUrl(u) {
	try {
		const p = new URL(u);
		return p.protocol === "https:" || p.protocol === "http:" ? p.href : null;
	} catch {
		return null;
	}
}
function clean(title) {
	const el = typeof document !== "undefined" ? document.createElement("textarea") : null;
	let t = String(title ?? "");
	if (el) {
		el.innerHTML = t;
		t = el.value;
	}
	return t.replace(/\s+/g, " ").trim().slice(0, 200);
}
async function fromRss(feed) {
	const json = await getJson(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feed.url)}`);
	if (json.status !== "ok") throw new Error("feed error");
	return (json.items ?? []).map((it) => ({
		title: clean(it.title),
		url: safeUrl(it.link),
		source: feed.name,
		time: Date.parse(`${String(it.pubDate).replace(" ", "T")}Z`) || null
	}));
}
async function fromGdelt() {
	return ((await getJson(`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent("(bitcoin OR ethereum OR crypto) sourcelang:english")}&mode=artlist&format=json&maxrecords=40&timespan=12h&sort=datedesc`)).articles ?? []).map((a) => {
		const m = String(a.seendate ?? "").match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
		return {
			title: clean(a.title),
			url: safeUrl(a.url),
			source: a.domain ?? "GDELT",
			time: m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null
		};
	});
}
async function fromHackerNews() {
	return ((await getJson(`https://hn.algolia.com/api/v1/search_by_date?query=bitcoin&tags=story&hitsPerPage=30&numericFilters=created_at_i>${Math.floor(Date.now() / 1e3) - 86400}`)).hits ?? []).map((h) => ({
		title: clean(h.title),
		url: safeUrl(h.url) ?? `https://news.ycombinator.com/item?id=${h.objectID}`,
		source: "Hacker News",
		time: h.created_at_i ? h.created_at_i * 1e3 : null
	}));
}
async function fetchHeadlines() {
	const sources = [];
	let all = [];
	(await Promise.allSettled(FEEDS.map(fromRss))).forEach((r, i) => {
		const ok = r.status === "fulfilled" && r.value.length > 0;
		sources.push({
			name: FEEDS[i].name,
			ok,
			count: ok ? r.value.length : 0
		});
		if (ok) all = all.concat(r.value);
	});
	for (const [name, fn] of [["GDELT", fromGdelt], ["Hacker News", fromHackerNews]]) {
		if (all.length >= 8) break;
		try {
			const items = await fn();
			sources.push({
				name,
				ok: items.length > 0,
				count: items.length
			});
			all = all.concat(items);
		} catch {
			sources.push({
				name,
				ok: false,
				count: 0
			});
		}
	}
	const seen = /* @__PURE__ */ new Set();
	return {
		headlines: all.filter((h) => h.title).filter((h) => {
			const k = h.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		}).sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).slice(0, 40),
		sources
	};
}
var MARKET_FEEDS = [
	{
		name: "CNBC",
		url: "https://www.cnbc.com/id/100003114/device/rss/rss.html"
	},
	{
		name: "MarketWatch",
		url: "https://feeds.content.dowjones.io/public/rss/mw_topstories"
	},
	{
		name: "Fierce Pharma",
		url: "https://www.fiercepharma.com/rss/xml"
	},
	{
		name: "STAT",
		url: "https://www.statnews.com/feed/"
	},
	{
		name: "OilPrice",
		url: "https://oilprice.com/rss/main"
	},
	{
		name: "Utility Dive",
		url: "https://www.utilitydive.com/feeds/news/"
	},
	{
		name: "TechCrunch",
		url: "https://techcrunch.com/feed/"
	}
];
async function fetchMarketHeadlines() {
	const sources = [];
	let all = [];
	(await Promise.allSettled(MARKET_FEEDS.map(fromRss))).forEach((r, i) => {
		const ok = r.status === "fulfilled" && r.value.length > 0;
		sources.push({
			name: MARKET_FEEDS[i].name,
			ok,
			count: ok ? r.value.length : 0
		});
		if (ok) all = all.concat(r.value);
	});
	const seen = /* @__PURE__ */ new Set();
	return {
		headlines: all.filter((h) => h.title).filter((h) => {
			const k = h.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		}).sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).slice(0, 120),
		sources
	};
}
function sectorHeadlines(headlines, sector) {
	const words = (sector.keywords ?? []).map((k) => k.toLowerCase());
	const tickers = new Set((sector.symbols ?? []).filter((t) => t.length >= 3));
	return (headlines ?? []).filter((h) => {
		const t = ` ${h.title.toLowerCase()} `;
		if (words.some((w) => t.includes(w))) return true;
		return (h.title.match(/\b[A-Z]{3,5}\b/g) ?? []).some((w) => tickers.has(w));
	});
}
async function fetchFearGreed() {
	try {
		const d = (await getJson("https://api.alternative.me/fng/?limit=1&format=json")).data?.[0];
		const value = Number(d?.value);
		if (!Number.isFinite(value)) return null;
		return {
			value,
			label: String(d.value_classification ?? "").slice(0, 30)
		};
	} catch {
		return null;
	}
}
// src/lib/coinbaseKeys.js
var KEY_STORAGE = "pp_cb_keys_v1";
var PROXY_URL = "http://localhost:9999";
function loadKeys() {
	try {
		return JSON.parse(localStorage.getItem("pp_cb_keys_v1") ?? "null");
	} catch {
		return null;
	}
}
function signedRequestsReady() {
	return true;
}
function parseCoinbaseKeyJson(raw) {
	if (typeof raw !== "string" || !raw.trim()) return null;
	let obj = null;
	try {
		obj = JSON.parse(raw);
	} catch {
		const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
		if (a >= 0 && b > a) try {
			obj = JSON.parse(raw.slice(a, b + 1));
		} catch {}
	}
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
	const str = (...keys) => {
		for (const k of keys) if (typeof obj[k] === "string" && obj[k].trim()) return obj[k].trim();
		return "";
	};
	const name = str("name", "keyName", "key_name", "apiKeyName", "api_key_name");
	const id = str("id", "apiKeyId", "api_key_id", "keyId", "key_id", "apiKey", "api_key");
	const apiKey = name.startsWith("organizations/") ? name : id || name;
	const apiSecret = str("privateKey", "private_key", "apiKeySecret", "apiSecret", "api_secret", "secret").replace(/\\r/g, "").replace(/\\n/g, "\n");
	if (!apiKey && !apiSecret) return null;
	return {
		apiKey,
		apiSecret
	};
}
// src/lib/coinbaseApi.js
var API_HOST = "api.coinbase.com";
var API_ORIGIN = `https://${API_HOST}`;
var API_PREFIX = "/api/v3/brokerage";
var enc = new TextEncoder();
function bytesToB64(bytes) {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}
function bytesToB64url(bytes) {
	return bytesToB64(bytes).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function jsonToB64url(obj) {
	return bytesToB64url(enc.encode(JSON.stringify(obj)));
}
function b64ToBytes(text) {
	const s = String(text).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
	if (!s || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
	const bare = s.replace(/=+$/, "");
	if (bare.length % 4 === 1) return null;
	try {
		const bin = atob(bare + "=".repeat((4 - bare.length % 4) % 4));
		return Uint8Array.from(bin, (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}
function randomHex(nBytes) {
	const b = crypto.getRandomValues(new Uint8Array(nBytes));
	return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
function concatBytes(...parts) {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}
function bytesEqual(a, b) {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}
function derNode(buf, pos) {
	if (pos + 2 > buf.length) throw new Error("Truncated DER");
	const tag = buf[pos];
	let p = pos + 1;
	let len = buf[p++];
	if (len & 128) {
		const n = len & 127;
		if (n < 1 || n > 3) throw new Error("Bad DER length");
		len = 0;
		for (let i = 0; i < n; i++) len = len * 256 + buf[p++];
	}
	if (p + len > buf.length) throw new Error("Truncated DER");
	return {
		tag,
		start: p,
		end: p + len
	};
}
function derChildren(buf, node) {
	const out = [];
	for (let p = node.start; p < node.end;) {
		const c = derNode(buf, p);
		out.push(c);
		p = c.end;
	}
	return out;
}
function derTLV(tag, value) {
	const n = value.length;
	const len = n < 128 ? [n] : n < 256 ? [129, n] : [
		130,
		n >> 8,
		n & 255
	];
	return concatBytes(new Uint8Array([tag, ...len]), value);
}
var OID_EC_PUBLIC_KEY = new Uint8Array([
	42,
	134,
	72,
	206,
	61,
	2,
	1
]);
var OID_P256 = new Uint8Array([
	42,
	134,
	72,
	206,
	61,
	3,
	1,
	7
]);
var OID_ED25519 = new Uint8Array([
	43,
	101,
	112
]);
var ED25519_PKCS8_PREFIX = new Uint8Array([
	48,
	46,
	2,
	1,
	0,
	48,
	5,
	6,
	3,
	43,
	101,
	112,
	4,
	34,
	4,
	32
]);
function parsePem(text) {
	const m = text.match(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/);
	if (!m) return null;
	const der = b64ToBytes(m[2]);
	return der ? {
		label: m[1],
		der
	} : null;
}
function pkcs8KeyType(der) {
	try {
		const algId = derChildren(der, derChildren(der, derNode(der, 0))[1]);
		const oid = der.slice(algId[0].start, algId[0].end);
		if (bytesEqual(oid, OID_ED25519)) return "ed25519";
		if (bytesEqual(oid, OID_EC_PUBLIC_KEY)) return "ecdsa";
	} catch {}
	return null;
}
function normalizeSecret(secret) {
	if (typeof secret !== "string") return "";
	let s = secret.trim();
	if (s.length >= 2 && /^(["']).*\1$/s.test(s)) s = s.slice(1, -1).trim();
	return s.replace(/\\r/g, "").replace(/\\n/g, "\n").replace(/\r/g, "").trim();
}
function normalizeKeyName(name) {
	if (typeof name !== "string") return "";
	let s = name.trim();
	if (s.length >= 2 && /^(["']).*\1$/s.test(s)) s = s.slice(1, -1).trim();
	return s;
}
function detectKeyType(secret) {
	const s = normalizeSecret(secret);
	if (!s) return null;
	if (s.includes("-----BEGIN")) {
		const pem = parsePem(s);
		if (!pem) return null;
		if (pem.label === "EC PRIVATE KEY") return "ecdsa";
		if (pem.label === "PRIVATE KEY") return pkcs8KeyType(pem.der);
		return null;
	}
	const raw = b64ToBytes(s);
	if (raw && (raw.length === 32 || raw.length === 64)) return "ed25519";
	return "hmac";
}
var KEY_TYPE_LABELS = {
	ed25519: "Ed25519 (CDP)",
	ecdsa: "ECDSA P-256 (CDP)",
	hmac: "Legacy HMAC"
};
function keyTypeLabel(type) {
	return KEY_TYPE_LABELS[type] ?? "Unrecognised key";
}
async function importEcdsa(pem) {
	const algo = {
		name: "ECDSA",
		namedCurve: "P-256"
	};
	if (pem.label === "PRIVATE KEY") return crypto.subtle.importKey("pkcs8", pem.der, algo, false, ["sign"]);
	const top = derNode(pem.der, 0);
	const kids = derChildren(pem.der, top);
	if (kids.length < 2 || kids[1].tag !== 4) throw new Error("Not an EC private key");
	const d = pem.der.slice(kids[1].start, kids[1].end);
	let curve = null, pub = null;
	for (const k of kids.slice(2)) {
		const inner = derNode(pem.der, k.start);
		if (k.tag === 160 && inner.tag === 6) curve = pem.der.slice(inner.start, inner.end);
		if (k.tag === 161 && inner.tag === 3) pub = pem.der.slice(inner.start + 1, inner.end);
	}
	if (curve && !bytesEqual(curve, OID_P256)) throw new Error("This EC key is not on the P-256 curve");
	if (d.length <= 32 && pub?.length === 65 && pub[0] === 4) {
		const jwk = {
			kty: "EC",
			crv: "P-256",
			ext: true,
			d: bytesToB64url(concatBytes(new Uint8Array(32 - d.length), d)),
			x: bytesToB64url(pub.slice(1, 33)),
			y: bytesToB64url(pub.slice(33))
		};
		try {
			return await crypto.subtle.importKey("jwk", jwk, algo, false, ["sign"]);
		} catch {}
	}
	const algId = derTLV(48, concatBytes(derTLV(6, OID_EC_PUBLIC_KEY), derTLV(6, OID_P256)));
	const pkcs8 = derTLV(48, concatBytes(new Uint8Array([
		2,
		1,
		0
	]), algId, derTLV(4, pem.der)));
	return crypto.subtle.importKey("pkcs8", pkcs8, algo, false, ["sign"]);
}
async function importEd25519(secret) {
	const pem = secret.includes("-----BEGIN") ? parsePem(secret) : null;
	const der = pem ? pem.der : concatBytes(ED25519_PKCS8_PREFIX, b64ToBytes(secret).slice(0, 32));
	return crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
}
var keyCache = /* @__PURE__ */ new Map();
async function importSigningKey(secret, type) {
	const cached = keyCache.get(secret);
	if (cached) return cached;
	const p = (async () => {
		try {
			if (type === "ecdsa") return {
				key: await importEcdsa(parsePem(secret)),
				alg: "ES256"
			};
			return {
				key: await importEd25519(secret),
				alg: "EdDSA"
			};
		} catch (e) {
			const hint = type === "ed25519" ? "This browser could not load the Ed25519 key — update the browser (Chrome 137+, Firefox 129+, Safari 17+), or re-copy the privateKey from the downloaded file." : "Paste the whole privateKey from the downloaded file, including the -----BEGIN … KEY----- and -----END … KEY----- lines.";
			throw new CoinbaseError("key_invalid", `Could not load the ${keyTypeLabel(type)} private key. ${hint}`, { detail: e?.message });
		}
	})();
	if (keyCache.size > 4) keyCache.clear();
	keyCache.set(secret, p);
	p.catch(() => keyCache.delete(secret));
	return p;
}
async function makeJWT(keyName, privateKey, method, fullPath) {
	const secret = normalizeSecret(privateKey);
	const type = detectKeyType(secret);
	if (type !== "ecdsa" && type !== "ed25519") throw new CoinbaseError("key_invalid", "Not a CDP private key.");
	const { key, alg } = await importSigningKey(secret, type);
	const kid = normalizeKeyName(keyName);
	const now = Math.floor(Date.now() / 1e3);
	const header = {
		alg,
		kid,
		nonce: randomHex(16),
		typ: "JWT"
	};
	const payload = {
		sub: kid,
		iss: "cdp",
		nbf: now,
		exp: now + 120,
		uri: `${method} ${API_HOST}${fullPath}`
	};
	const msg = `${jsonToB64url(header)}.${jsonToB64url(payload)}`;
	let sig;
	if (alg === "ES256") sig = new Uint8Array(await crypto.subtle.sign({
		name: "ECDSA",
		hash: "SHA-256"
	}, key, enc.encode(msg)));
	else sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, enc.encode(msg)));
	return `${msg}.${bytesToB64url(sig)}`;
}
async function hmacHex(secret, message) {
	const key = await crypto.subtle.importKey("raw", enc.encode(secret), {
		name: "HMAC",
		hash: "SHA-256"
	}, false, ["sign"]);
	const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
	return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function authHeaders(apiKey, apiSecret, method, fullPath, bodyStr = "") {
	const secret = normalizeSecret(apiSecret);
	const type = detectKeyType(secret);
	if (!type) throw new CoinbaseError("key_invalid", "The saved private key is not recognised. Paste the privateKey value from the JSON file Coinbase gave you.");
	if (!normalizeKeyName(apiKey)) throw new CoinbaseError("key_invalid", "The API key name / id is missing.");
	if (type === "hmac") {
		const timestamp = String(Math.floor(Date.now() / 1e3));
		const requestPath = fullPath;
		return {
			"Content-Type": "application/json",
			"CB-ACCESS-KEY": normalizeKeyName(apiKey),
			"CB-ACCESS-SIGN": await hmacHex(secret, timestamp + method + requestPath + bodyStr),
			"CB-ACCESS-TIMESTAMP": timestamp
		};
	}
	return {
		"Content-Type": "application/json",
		Authorization: `Bearer ${await makeJWT(apiKey, secret, method, fullPath)}`
	};
}
var CoinbaseError = class extends Error {
	constructor(kind, message, { status = null, detail = null } = {}) {
		super(message || kind);
		this.name = "CoinbaseError";
		this.kind = kind;
		this.status = status;
		this.detail = detail;
	}
};
function timeoutSignal(ms) {
	return typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(ms) : void 0;
}
function coinbaseErrorText(json, text) {
	const parts = [
		json?.error,
		json?.message,
		json?.error_details,
		json?.preview_failure_reason
	].filter((v) => typeof v === "string" && v.trim());
	return (parts.length ? parts.join(" · ") : String(text ?? "").trim()).slice(0, 400);
}
async function checkProxy(proxyUrl = PROXY_URL) {
	return {
		proxy: "not needed in the iPhone app",
		version: 2
	};
}
async function req(apiKey, apiSecret, method, path, body, params, origin, proxied) {
	const bodyStr = body ? JSON.stringify(body) : "";
	const query = params ? new URLSearchParams(params).toString() : "";
	const fullPath = API_PREFIX + path;
	const url = origin + fullPath + (query ? `?${query}` : "");
	const headers = await authHeaders(apiKey, apiSecret, method, fullPath, bodyStr);
	let res;
	try {
		res = !proxied ? await nativeRequest(url, {
			method,
			headers,
			body: body ? bodyStr : void 0,
			timeoutMs: 3e4
		}) : await fetch(url, {
			method,
			headers,
			body: body ? bodyStr : void 0,
			signal: timeoutSignal(3e4)
		});
	} catch (e) {
		if (!proxied) throw new CoinbaseError("network", "Could not reach api.coinbase.com — check the phone's internet connection.", { detail: e?.message });
		if (proxied) throw new CoinbaseError("proxy_unreachable", `Could not reach the local proxy at ${origin}.`, { detail: e?.message });
		throw new CoinbaseError("proxy_off", "Coinbase does not accept signed requests straight from a web page. Turn on the local proxy.", { detail: e?.message });
	}
	const text = typeof res.text === "string" ? res.text : await res.text().catch(() => "");
	let json = null;
	try {
		json = JSON.parse(text);
	} catch {}
	if (res.ok) return json;
	const detail = coinbaseErrorText(json, text);
	if (proxied && json?.error === "proxy_forbidden_origin") throw new CoinbaseError("proxy_forbidden_origin", "The local proxy is configured for another website.", { status: res.status });
	if (proxied && (json?.error === "proxy_upstream_error" || json?.error === "proxy_timeout")) throw new CoinbaseError("proxy_upstream", `The local proxy is running but could not get an answer from api.coinbase.com (HTTP ${res.status}).`, {
		status: res.status,
		detail: json.message ?? detail
	});
	if (res.status === 401 || res.status === 403) throw new CoinbaseError("auth", `Coinbase rejected the API key (HTTP ${res.status})${detail ? `: ${detail}` : ""}`, {
		status: res.status,
		detail
	});
	throw new CoinbaseError("http", `Coinbase returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`, {
		status: res.status,
		detail
	});
}
function describeCoinbaseError(err, { keyType = null, proxyUrl = PROXY_URL } = {}) {
	const kind = err instanceof CoinbaseError ? err.kind : "network";
	const detail = err?.detail ?? (err instanceof CoinbaseError ? null : String(err?.message ?? err));
	const status = err?.status ?? null;
	const startSteps = [
		"Download cors-proxy.js from this page (button below).",
		"Open Terminal (Mac) or Command Prompt (Windows) in the folder you saved it to, and run: node cors-proxy.js — Node.js is free from nodejs.org.",
		"Keep that window open while you use this site.",
		"If Chrome asks to let this site \"access other apps and services on this device\" or \"devices on your local network\", click Allow. If you clicked Block before, re-allow it from the icon at the left of the address bar."
	];
	switch (kind) {
		case "proxy_off": return {
			kind,
			status,
			detail,
			title: "Local proxy is switched off",
			summary: "Coinbase does not accept signed requests straight from a web page. Turn on the local proxy.",
			steps: ["Turn on \"Proxy\" on the Live page.", ...startSteps]
		};
		case "proxy_unreachable": return {
			kind,
			status,
			detail,
			title: `Can't reach the local proxy at ${proxyUrl}`,
			summary: `The local proxy is not running or the browser blocked it — run "node cors-proxy.js" and keep the window open; if Chrome asks to allow access to your local network, click Allow.`,
			steps: startSteps
		};
		case "proxy_wrong_service": return {
			kind,
			status,
			detail,
			title: `Another program is using ${proxyUrl}`,
			summary: `Something other than cors-proxy.js is answering on ${proxyUrl} — close it and run "node cors-proxy.js".`,
			steps: ["Close the other program using port 9999 (or restart the computer).", ...startSteps.slice(1)]
		};
		case "proxy_upstream": return {
			kind,
			status,
			detail,
			title: "The proxy is running but could not reach Coinbase",
			summary: `The local proxy could not reach api.coinbase.com${detail ? ` (${detail})` : ""} — check your internet connection and try again.`,
			steps: ["Check this computer's internet connection.", "Look at the proxy window for an error message, then try again."]
		};
		case "proxy_outdated": return {
			kind,
			status,
			detail,
			title: "Your copy of the local proxy is out of date",
			summary: "Your copy of cors-proxy.js is out of date — download it again from this page, stop the old one (Ctrl+C in its window), and run \"node cors-proxy.js\".",
			steps: ["Stop the old proxy: click its window and press Ctrl+C.", ...startSteps]
		};
		case "proxy_forbidden_origin": return {
			kind,
			status,
			detail,
			title: "The local proxy refused this page",
			summary: "This site is not the origin selected when the local proxy started.",
			steps: ["Verify your site address, then restart the local proxy with the exact HTTPS origin shown below."]
		};
		case "order_rejected": return {
			kind,
			status,
			detail,
			title: "Coinbase rejected the order",
			summary: err.message,
			steps: ["Nothing was bought or sold. Check the amount, your available balance and the coin, then try again."]
		};
		case "auth": {
			const typeText = keyType ? keyTypeLabel(keyType) : "unrecognised";
			const steps = [
				`Detected key type: ${typeText}.`,
				"The key needs the \"View\" permission (and \"Trade\" to place orders) — check it on the Coinbase Developer Platform API keys page.",
				"If the key has an IP allowlist, Coinbase rejects requests from any other IP address — add this device's public IP, or create a key without an allowlist (a phone on mobile data changes IP address often, so the iPhone app needs a key without one).",
				"Paste the full key name / id exactly as in the downloaded file: \"organizations/…/apiKeys/…\" (the \"name\" field) or the whole \"id\" value.",
				"This device's clock must be correct — each signed request is only valid for 2 minutes."
			];
			if (keyType === "hmac") steps.push("Legacy keys may no longer work — create a new key on the Coinbase Developer Platform and paste its JSON file.");
			if (keyType === "ed25519") steps.push("If an Ed25519 key keeps being rejected, create a new key with the ECDSA signature algorithm (under \"Advanced settings\" when creating the key) and paste that file instead.");
			return {
				kind,
				status,
				detail,
				title: `Coinbase rejected the API key (HTTP ${status})`,
				summary: `Coinbase rejected the ${typeText} API key (HTTP ${status}) — check it has "View" permission, any IP allowlist, and that the full key name/id was pasted.`,
				steps
			};
		}
		case "http": return {
			kind,
			status,
			detail,
			title: `Coinbase returned HTTP ${status}`,
			summary: `Coinbase returned HTTP ${status}${detail ? `: ${detail}` : ""}`,
			steps: []
		};
		case "key_invalid": return {
			kind,
			status,
			detail,
			title: "The saved API key could not be used",
			summary: err.message,
			steps: ["Open \"Edit\" on the Live page and paste the JSON file you downloaded from Coinbase again."]
		};
		default: return {
			kind: "network",
			status,
			detail,
			title: "Could not connect to Coinbase",
			summary: `Could not connect to Coinbase${detail ? `: ${detail}` : ""}`,
			steps: []
		};
	}
}
function orderResult(json) {
	if (json && json.success === false) {
		const er = json.error_response ?? {};
		throw new CoinbaseError("order_rejected", `Coinbase rejected the order: ${er.message || er.preview_failure_reason || er.error || json.failure_reason || "no reason given"}`, { detail: String(er.error_details ?? "").slice(0, 300) });
	}
	return json;
}
var EQUITY_MARKET_METADATA = {
	equity_trading_session: "EQUITY_TRADING_SESSION_NORMAL",
	displayed_order_config: "MARKET_GFD"
};
function createCoinbaseClient(apiKey, apiSecret, proxyBaseIn = null) {
	const proxyBase = null;
	const origin = API_ORIGIN;
	const r = (m, p, b = null, q = null) => req(apiKey, apiSecret, m, p, b, q, origin, Boolean(proxyBase));
	const order = (body) => r("POST", "/orders", body).then(orderResult);
	const id = (v) => encodeURIComponent(String(v));
	const cancelOrders = (orderIds) => r("POST", "/orders/batch_cancel", { order_ids: [...orderIds].map(String) });
	return {
		getAccounts: () => r("GET", "/accounts"),
		getAllAccounts: async () => {
			const accounts = [];
			let cursor = null;
			for (let page = 0; page < 20; page++) {
				const json = await r("GET", "/accounts", null, cursor ? {
					limit: "250",
					cursor
				} : { limit: "250" });
				accounts.push(...json?.accounts ?? []);
				cursor = json?.has_next && json?.cursor ? json.cursor : null;
				if (!cursor) break;
			}
			return { accounts };
		},
		getProduct: (productId) => r("GET", `/products/${id(productId)}`),
		getOrder: (orderId) => r("GET", `/orders/historical/${id(orderId)}`),
		getKeyPermissions: () => r("GET", "/key_permissions"),
		listPortfolios: () => r("GET", "/portfolios"),
		getPortfolioBreakdown: (uuid) => r("GET", `/portfolios/${id(uuid)}`),
		placeMarketBuy: (clientOrderId, productId, quoteSize) => order({
			client_order_id: clientOrderId,
			product_id: productId,
			side: "BUY",
			order_configuration: { market_market_ioc: { quote_size: String(quoteSize) } }
		}),
		placeMarketSell: (clientOrderId, productId, baseSize) => order({
			client_order_id: clientOrderId,
			product_id: productId,
			side: "SELL",
			order_configuration: { market_market_ioc: { base_size: String(baseSize) } }
		}),
		placeLimitOrder: (clientOrderId, productId, side, baseSize, limitPrice) => order({
			client_order_id: clientOrderId,
			product_id: productId,
			side,
			order_configuration: { limit_limit_gtc: {
				base_size: String(baseSize),
				limit_price: String(limitPrice)
			} }
		}),
		placeEquityMarketBuy: (clientOrderId, productId, quoteSize) => order({
			client_order_id: clientOrderId,
			product_id: productId,
			side: "BUY",
			order_configuration: { market_market_ioc: { quote_size: String(quoteSize) } },
			equity_order_metadata: { ...EQUITY_MARKET_METADATA }
		}),
		placeEquityMarketSell: (clientOrderId, productId, baseSize) => order({
			client_order_id: clientOrderId,
			product_id: productId,
			side: "SELL",
			order_configuration: { market_market_ioc: { base_size: String(baseSize) } },
			equity_order_metadata: { ...EQUITY_MARKET_METADATA }
		}),
		placeStopLimitSell: (clientOrderId, productId, baseSize, stopPrice, limitPrice) => order({
			client_order_id: clientOrderId,
			product_id: productId,
			side: "SELL",
			order_configuration: { stop_limit_stop_limit_gtc: {
				base_size: String(baseSize),
				limit_price: String(limitPrice),
				stop_price: String(stopPrice),
				stop_direction: "STOP_DIRECTION_STOP_DOWN"
			} }
		}),
		cancelOrders,
		cancelOrder: (orderId) => cancelOrders([orderId]),
		listOrders: (params = {}) => r("GET", "/orders/historical/batch", null, params),
		getBestBidAsk: (productIds) => r("GET", "/best_bid_ask", null, { product_ids: productIds })
	};
}
// src/desk/data/balance.js
async function fetchCoinbaseBalance() {
	const keys = loadKeys();
	if (!keys?.apiKey || !keys?.apiSecret) return { connected: false };
	const keyType = detectKeyType(keys.apiSecret);
	const fail = (e) => {
		const d = describeCoinbaseError(e, {
			keyType,
			proxyUrl: PROXY_URL
		});
		return {
			connected: true,
			ok: false,
			error: d.summary,
			kind: d.kind,
			title: d.title,
			steps: d.steps,
			keyType
		};
	};
	if (!signedRequestsReady()) return fail(new CoinbaseError("proxy_off"));
	try {
		await checkProxy(PROXY_URL);
		const data = await createCoinbaseClient(keys.apiKey, keys.apiSecret, PROXY_URL).getAccounts();
		let cash = 0, assets = 0;
		for (const a of data?.accounts ?? []) {
			const v = Number(a.available_balance?.value ?? 0);
			if (!(v > 0)) continue;
			if (a.currency === "USD" || a.currency === "USDC") cash += v;
			else assets += 1;
		}
		return {
			connected: true,
			ok: true,
			cash,
			assets
		};
	} catch (e) {
		return fail(e);
	}
}
// src/lib/twelveData.js
var BASE = "https://api.twelvedata.com";
var TD_KEY_STORAGE = "pp_twelvedata_key_v1";
var LEDGER_KEY = "pp_twelvedata_ledger_v1";
var MINUTE_LIMIT = 7;
var DAY_LIMIT = 800;
var SOFT_DAY_LIMIT = 760;
var TIMEOUT_MS = 15e3;
function loadTdKey() {
	try {
		return localStorage.getItem("pp_twelvedata_key_v1") || null;
	} catch {
		return null;
	}
}
var TdError = class extends Error {
	constructor(kind, message, status = null) {
		super(message);
		this.kind = kind;
		this.status = status;
	}
};
function explainTdError(err) {
	switch (err?.kind) {
		case "no-key": return "Add your free Twelve Data key on the Portfolio page so the desk can read stock charts.";
		case "bad-key": return "Twelve Data rejected the API key — check it on the Portfolio page.";
		case "day-limit": return "Today's free Twelve Data allowance (800 requests) is used up; stock data resumes after midnight UTC (7 pm ET in winter, 8 pm in summer).";
		case "minute-limit": return "Waiting for the next minute to stay within the free Twelve Data limit.";
		case "plan": return "That data needs a paid Twelve Data plan, so the desk skips it.";
		case "not-found": return "Twelve Data does not know that symbol.";
		case "blocked": return "The browser got no answer from Twelve Data (api.twelvedata.com) — an ad or privacy blocker, a VPN or a network filter may be blocking it.";
		case "timeout": return "Twelve Data took too long to answer.";
		case "http": return `Twelve Data answered with an error (HTTP ${err.status}).`;
		default: return String(err?.message ?? "Unknown Twelve Data error");
	}
}
var utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
var minuteOf = (t = Date.now()) => Math.floor(t / 6e4);
function readLedger() {
	let l;
	try {
		l = JSON.parse(localStorage.getItem(LEDGER_KEY) ?? "null");
	} catch {
		l = null;
	}
	const now = Date.now();
	if (!l || l.day !== utcDay(now)) l = {
		day: utcDay(now),
		used: 0,
		minute: minuteOf(now),
		minuteUsed: 0
	};
	if (l.minute !== minuteOf(now)) {
		l.minute = minuteOf(now);
		l.minuteUsed = 0;
	}
	return l;
}
function writeLedger(l) {
	try {
		localStorage.setItem(LEDGER_KEY, JSON.stringify(l));
	} catch {}
}
function tdUsage() {
	const l = readLedger();
	return {
		usedToday: l.used,
		dayLimit: DAY_LIMIT,
		softDayLimit: SOFT_DAY_LIMIT,
		usedThisMinute: l.minuteUsed,
		minuteLimit: MINUTE_LIMIT
	};
}
var sleep$1 = (ms) => new Promise((r) => setTimeout(r, ms));
async function reserve(n) {
	for (;;) {
		const l = readLedger();
		if (l.used + n > SOFT_DAY_LIMIT) throw new TdError("day-limit", "Daily Twelve Data allowance used up");
		if (l.minuteUsed + n <= MINUTE_LIMIT) {
			l.used += n;
			l.minuteUsed += n;
			writeLedger(l);
			return;
		}
		const wait = (minuteOf() + 1) * 6e4 - Date.now() + 1500;
		await sleep$1(Math.max(500, wait));
	}
}
function markDayExhausted() {
	const l = readLedger();
	l.used = DAY_LIMIT;
	writeLedger(l);
}
function classify(status, body) {
	const code = typeof body?.code === "number" ? body.code : status;
	const msg = String(body?.message ?? "");
	if (code === 429) {
		const daily = /day/i.test(msg) && !/minute/i.test(msg);
		return new TdError(daily ? "day-limit" : "minute-limit", daily ? "Daily allowance used up" : "Minute allowance used up", 429);
	}
	if (/available starting with/i.test(msg)) return new TdError("plan", "Needs a paid plan", code);
	if (code === 401 || code === 403 || /api ?key/i.test(msg)) return new TdError("bad-key", "API key rejected", code);
	if (code === 404 || /not found|invalid symbol|symbol .*not/i.test(msg)) return new TdError("not-found", "Symbol not found", code);
	return new TdError("http", `HTTP ${code}`, code);
}
async function get(path, params) {
	const key = loadTdKey();
	if (!key) throw new TdError("no-key", "No Twelve Data key");
	return getWithKey(path, params, key);
}
async function getWithKey(path, params, key) {
	const qs = new URLSearchParams({
		...params,
		apikey: key
	}).toString();
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
	try {
		let res;
		try {
			res = await fetch(`${BASE}${path}?${qs}`, { signal: ctl.signal });
		} catch (e) {
			throw new TdError(e?.name === "AbortError" ? "timeout" : "blocked", "No answer from Twelve Data");
		}
		let body = null;
		try {
			body = JSON.parse(await res.text());
		} catch (e) {
			if (e?.name === "AbortError") throw new TdError("timeout", "Twelve Data took too long");
			body = null;
		}
		if (!res.ok || body && body.status === "error" && typeof body.code === "number") throw classify(res.status, body);
		if (!body || typeof body !== "object") throw new TdError("bad-data", "Unreadable answer from Twelve Data");
		return body;
	} finally {
		clearTimeout(timer);
	}
}
async function batched(path, symbols, params) {
	await reserve(symbols.length);
	try {
		return await get(path, {
			...params,
			symbol: symbols.join(",")
		});
	} catch (e) {
		if (e.kind === "minute-limit") {
			const wait = (minuteOf() + 1) * 6e4 - Date.now() + 1500;
			await sleep$1(Math.max(1e3, wait));
			await reserve(symbols.length);
			return get(path, {
				...params,
				symbol: symbols.join(",")
			});
		}
		if (e.kind === "day-limit") markDayExhausted();
		throw e;
	}
}
function perSymbol(body, symbols) {
	if (symbols.length === 1) return { [symbols[0]]: body };
	const out = {};
	const keys = Object.keys(body);
	for (const s of symbols) {
		const k = keys.find((x) => x.toUpperCase() === s);
		out[s] = k ? body[k] : null;
	}
	return out;
}
function parseDate$1(str) {
	const m = String(str ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
	return m ? {
		time: Date.UTC(+m[1], +m[2] - 1, +m[3]),
		date: `${m[1]}-${m[2]}-${m[3]}`
	} : null;
}
var chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
var FATAL = /* @__PURE__ */ new Set([
	"bad-key",
	"day-limit",
	"no-key"
]);
async function tdTimeSeries(symbols, { outputsize = 400 } = {}) {
	const syms = [...new Set(symbols.map((s) => String(s).toUpperCase()))];
	const data = {}, errors = {};
	let fatal = null;
	for (const part of chunk(syms, MINUTE_LIMIT)) {
		if (fatal) {
			for (const s of part) errors[s] = fatal;
			continue;
		}
		let body;
		try {
			body = await batched("/time_series", part, {
				interval: "1day",
				outputsize: String(outputsize),
				order: "asc"
			});
		} catch (e) {
			const err = e instanceof TdError ? e : new TdError("blocked", String(e?.message ?? e));
			for (const s of part) errors[s] = err;
			if (FATAL.has(err.kind)) fatal = err;
			continue;
		}
		const map = perSymbol(body, part);
		for (const s of part) {
			const v = map[s];
			if (!v || v.status === "error" || !Array.isArray(v.values)) {
				errors[s] = v?.status === "error" ? classify(v.code, v) : new TdError("bad-data", "No data");
				continue;
			}
			const rows = [];
			for (const r of v.values) {
				const d = parseDate$1(r.datetime);
				const close = Number(r.close);
				if (!d || !(close > 0)) continue;
				rows.push({
					...d,
					open: Number(r.open),
					high: Number(r.high),
					low: Number(r.low),
					close,
					volume: Number(r.volume ?? 0)
				});
			}
			rows.sort((a, b) => a.time - b.time);
			data[s] = rows;
		}
	}
	return {
		data,
		errors
	};
}
async function tdQuotes(symbols) {
	const syms = [...new Set(symbols.map((s) => String(s).toUpperCase()))];
	const use = syms.slice(0, MINUTE_LIMIT);
	const quotes = {}, errors = {};
	for (const s of syms.slice(MINUTE_LIMIT)) errors[s] = new TdError("minute-limit", "skipped to stay within the free limit");
	if (!use.length) return {
		quotes,
		errors
	};
	let body;
	try {
		body = await batched("/quote", use, {});
	} catch (e) {
		const err = e instanceof TdError ? e : new TdError("blocked", String(e?.message ?? e));
		for (const s of use) errors[s] = err;
		return {
			quotes,
			errors
		};
	}
	const map = perSymbol(body, use);
	for (const s of use) {
		const q = map[s];
		if (!q || q.status === "error") {
			errors[s] = q ? classify(q.code, q) : new TdError("bad-data", "No quote");
			continue;
		}
		const price = Number(q.close);
		if (!(price > 0)) {
			errors[s] = new TdError("bad-data", "No price");
			continue;
		}
		const ts = Number(q.last_quote_at ?? q.timestamp);
		quotes[s] = {
			price,
			open: Number(q.open),
			high: Number(q.high),
			low: Number(q.low),
			prevClose: Number(q.previous_close),
			volume: Number(q.volume ?? 0),
			isMarketOpen: q.is_market_open === true,
			time: ts > 0 ? ts * 1e3 : null,
			high52: Number(q.fifty_two_week?.high) || null,
			low52: Number(q.fifty_two_week?.low) || null
		};
	}
	return {
		quotes,
		errors
	};
}
// src/server/idb.js
async function idbGet(key) {
	try {
		return JSON.parse(await cacheGet(key));
	} catch {
		return null;
	}
}
async function idbSet(key, value) {
	try {
		await cacheSet(key, JSON.stringify(value));
	} catch {}
}
// src/desk/data/usMarket.js
var TZ = "America/New_York";
var DAY_MS = 864e5;
var CLOSE_GRACE_MS = 9e5;
var HOLIDAYS = {
	"2025-01-01": "New Year's Day",
	"2025-01-09": "National Day of Mourning",
	"2025-01-20": "Martin Luther King Jr. Day",
	"2025-02-17": "Presidents' Day",
	"2025-04-18": "Good Friday",
	"2025-05-26": "Memorial Day",
	"2025-06-19": "Juneteenth",
	"2025-07-04": "Independence Day",
	"2025-09-01": "Labor Day",
	"2025-11-27": "Thanksgiving",
	"2025-12-25": "Christmas",
	"2026-01-01": "New Year's Day",
	"2026-01-19": "Martin Luther King Jr. Day",
	"2026-02-16": "Presidents' Day",
	"2026-04-03": "Good Friday",
	"2026-05-25": "Memorial Day",
	"2026-06-19": "Juneteenth",
	"2026-07-03": "Independence Day",
	"2026-09-07": "Labor Day",
	"2026-11-26": "Thanksgiving",
	"2026-12-25": "Christmas",
	"2027-01-01": "New Year's Day",
	"2027-01-18": "Martin Luther King Jr. Day",
	"2027-02-15": "Presidents' Day",
	"2027-03-26": "Good Friday",
	"2027-05-31": "Memorial Day",
	"2027-06-18": "Juneteenth",
	"2027-07-05": "Independence Day",
	"2027-09-06": "Labor Day",
	"2027-11-25": "Thanksgiving",
	"2027-12-24": "Christmas"
};
var LISTED_YEARS = /* @__PURE__ */ new Set([
	2025,
	2026,
	2027
]);
var pad = (n) => String(n).padStart(2, "0");
var ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
function parseDate(s) {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
	if (!m) return null;
	const y = +m[1], mo = +m[2], d = +m[3];
	const t = Date.UTC(y, mo - 1, d);
	const back = new Date(t);
	if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
	return {
		y,
		m: mo,
		d,
		t
	};
}
var dateOfUtc = (t) => new Date(t).toISOString().slice(0, 10);
var addDays = (dateStr, n) => dateOfUtc(parseDate(dateStr).t + n * DAY_MS);
var weekdayOf = (dateStr) => new Date(parseDate(dateStr).t).getUTCDay();
var partsFmt = null;
function etParts(ms) {
	partsFmt ??= new Intl.DateTimeFormat("en-US", {
		timeZone: TZ,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit"
	});
	const p = {};
	for (const { type, value } of partsFmt.formatToParts(new Date(ms))) p[type] = value;
	return {
		y: +p.year,
		m: +p.month,
		d: +p.day,
		hour: +p.hour % 24,
		minute: +p.minute,
		second: +p.second
	};
}
function etDateOf(ms) {
	const p = etParts(ms);
	return ymd(p.y, p.m, p.d);
}
function etTime(dateStr, hour, minute) {
	const { y, m, d } = parseDate(dateStr);
	const wall = Date.UTC(y, m - 1, d, hour, minute);
	let t = wall;
	for (let i = 0; i < 3; i++) {
		const p = etParts(t);
		const diff = wall - Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute, p.second);
		if (diff === 0) break;
		t += diff;
	}
	return t;
}
function nthWeekday(y, month, weekday, n) {
	if (n > 0) return ymd(y, month, 1 + (weekday - new Date(Date.UTC(y, month - 1, 1)).getUTCDay() + 7) % 7 + (n - 1) * 7);
	const lastDay = new Date(Date.UTC(y, month, 0)).getUTCDate();
	return ymd(y, month, lastDay - (new Date(Date.UTC(y, month - 1, lastDay)).getUTCDay() - weekday + 7) % 7);
}
function easterSunday(y) {
	const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
	const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
	const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
	const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
	return ymd(y, Math.floor((h + l - 7 * m + 114) / 31), (h + l - 7 * m + 114) % 31 + 1);
}
function observed(dateStr, { skipSaturday = false } = {}) {
	const wd = weekdayOf(dateStr);
	if (wd === 6) return skipSaturday ? null : addDays(dateStr, -1);
	if (wd === 0) return addDays(dateStr, 1);
	return dateStr;
}
function computedHolidays(y) {
	const out = {};
	const add = (d, name) => {
		if (d) out[d] = name;
	};
	add(observed(ymd(y, 1, 1), { skipSaturday: true }), "New Year's Day");
	add(nthWeekday(y, 1, 1, 3), "Martin Luther King Jr. Day");
	add(nthWeekday(y, 2, 1, 3), "Presidents' Day");
	add(addDays(easterSunday(y), -2), "Good Friday");
	add(nthWeekday(y, 5, 1, -1), "Memorial Day");
	if (y >= 2022) add(observed(ymd(y, 6, 19)), "Juneteenth");
	add(observed(ymd(y, 7, 4)), "Independence Day");
	add(nthWeekday(y, 9, 1, 1), "Labor Day");
	add(nthWeekday(y, 11, 4, 4), "Thanksgiving");
	add(observed(ymd(y, 12, 25)), "Christmas");
	return out;
}
var computedCache = /* @__PURE__ */ new Map();
function holidayName(dateStr) {
	const y = +dateStr.slice(0, 4);
	if (LISTED_YEARS.has(y)) return HOLIDAYS[dateStr] ?? null;
	if (!computedCache.has(y)) computedCache.set(y, computedHolidays(y));
	return computedCache.get(y)[dateStr] ?? null;
}
function isTradingDay(dateStr) {
	if (!parseDate(dateStr)) return false;
	const wd = weekdayOf(dateStr);
	return wd !== 0 && wd !== 6 && !holidayName(dateStr);
}
function isEarlyClose(dateStr) {
	if (!isTradingDay(dateStr)) return false;
	const { y, m, d } = parseDate(dateStr);
	if (m === 12 && d === 24) return true;
	if (m === 7 && d === 3) return true;
	return dateStr === addDays(nthWeekday(y, 11, 4, 4), 1);
}
function stepTradingDay(dateStr, dir) {
	let d = dateStr;
	for (let i = 0; i < 20; i++) {
		d = addDays(d, dir);
		if (isTradingDay(d)) return d;
	}
	return d;
}
var sessionOpen = (dateStr) => etTime(dateStr, 9, 30);
var sessionClose = (dateStr) => etTime(dateStr, isEarlyClose(dateStr) ? 13 : 16, 0);
var WEEKDAYS = [
	"Sun",
	"Mon",
	"Tue",
	"Wed",
	"Thu",
	"Fri",
	"Sat"
];
var MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec"
];
function clockLabel(hour, minute) {
	return `${hour % 12 === 0 ? 12 : hour % 12}:${pad(minute)} ${hour < 12 ? "am" : "pm"} ET`;
}
function dayLabel(dateStr, todayStr) {
	if (dateStr === todayStr) return "today";
	const days = Math.round((parseDate(dateStr).t - parseDate(todayStr).t) / DAY_MS);
	const wd = WEEKDAYS[weekdayOf(dateStr)];
	if (days <= 6) return wd;
	const { m, d } = parseDate(dateStr);
	return `${wd} ${MONTHS[m - 1]} ${d}`;
}
function usMarketStatus(now = Date.now()) {
	const todayET = etDateOf(now);
	const trading = isTradingDay(todayET);
	const wd = weekdayOf(todayET);
	const holiday = trading || wd === 0 || wd === 6 ? null : holidayName(todayET);
	const earlyClose = isEarlyClose(todayET);
	let open = false, reason, closesAt = null, openedAt = null, nextOpenDay;
	let todayDone = false;
	if (!trading) {
		reason = holiday ? "holiday" : "weekend";
		nextOpenDay = stepTradingDay(todayET, 1);
	} else {
		const o = sessionOpen(todayET), c = sessionClose(todayET);
		todayDone = now >= c + CLOSE_GRACE_MS;
		if (now < o) {
			reason = "before-open";
			nextOpenDay = todayET;
		} else if (now >= c) {
			reason = "after-close";
			nextOpenDay = stepTradingDay(todayET, 1);
		} else {
			open = true;
			reason = null;
			closesAt = c;
			openedAt = o;
			nextOpenDay = stepTradingDay(todayET, 1);
		}
	}
	const opens = `opens ${dayLabel(nextOpenDay, todayET)} ${clockLabel(9, 30)}`;
	let label;
	if (open) label = `Market open — closes ${clockLabel(earlyClose ? 13 : 16, 0)}${earlyClose ? " (early close)" : ""}`;
	else if (reason === "weekend") label = `Market closed (weekend) — ${opens}`;
	else if (reason === "holiday") label = `Market closed (${holiday}) — ${opens}`;
	else if (reason === "before-open") label = `Market not open yet — ${opens}`;
	else label = `Market closed for the day — ${opens}`;
	return {
		open,
		reason,
		todayET,
		closesAt,
		openedAt,
		nextOpen: sessionOpen(nextOpenDay),
		lastCompletedSession: todayDone ? todayET : stepTradingDay(todayET, -1),
		earlyClose,
		holiday,
		label
	};
}
// src/desk/data/stocks.js
var STORE_KEY = "stock_daily_v1";
var FULL_BARS = 260;
var QUOTE_TTL = 24e4;
var MAX_QUOTES = 6;
var NOT_FOUND_MS = 864e5;
var store = null;
var loading = null;
var notFound = {};
var quoteCache = {};
var listeners$1 = /* @__PURE__ */ new Set();
var st = {
	total: 0,
	refreshing: false,
	pending: [],
	lastRefresh: null,
	error: null,
	errorKind: null
};
var wanted = [];
var priorityList = [];
var loop = null;
var pack = (c) => [
	c.time,
	c.open,
	c.high,
	c.low,
	c.close,
	c.volume
];
var unpack = (r) => ({
	time: r[0],
	date: new Date(r[0]).toISOString().slice(0, 10),
	open: r[1],
	high: r[2],
	low: r[3],
	close: r[4],
	volume: r[5]
});
async function ensureStore() {
	if (store) return store;
	loading ??= idbGet(STORE_KEY).then((v) => {
		store = v && typeof v === "object" ? v : {};
		return store;
	});
	return loading;
}
function persist() {
	return idbSet(STORE_KEY, store);
}
function stockDataStatus() {
	const keySet = !!loadTdKey();
	return {
		keySet,
		loaded: store ? wanted.filter((s) => (store[s]?.rows?.length ?? 0) >= 60).length : 0,
		total: wanted.length || st.total,
		refreshing: st.refreshing,
		pending: [...st.pending],
		lastRefresh: st.lastRefresh,
		error: keySet ? st.error : null,
		errorKind: keySet ? st.errorKind : "no-key",
		credits: tdUsage(),
		market: usMarketStatus()
	};
}
function emit$1() {
	const s = stockDataStatus();
	for (const fn of listeners$1) try {
		fn(s);
	} catch {}
}
function isStale(sym, lastSession) {
	const e = store[sym];
	return !e?.rows?.length || (e.lastDate ?? "") < lastSession;
}
function closedRows(rows, market) {
	return rows.filter((r) => r.date <= market.lastCompletedSession);
}
function merge(sym, rows, market) {
	const closed = closedRows(rows, market);
	if (!closed.length) return;
	const prev = store[sym]?.rows ?? [];
	const byTime = new Map(prev.map((r) => [r[0], r]));
	for (const c of closed) byTime.set(c.time, pack(c));
	const all = [...byTime.values()].sort((a, b) => a[0] - b[0]).slice(-420);
	store[sym] = {
		fetchedAt: Date.now(),
		lastDate: new Date(all[all.length - 1][0]).toISOString().slice(0, 10),
		rows: all
	};
}
async function getStockDaily(symbols) {
	await ensureStore();
	const market = usMarketStatus();
	const daily = {}, stale = {};
	for (const sym of symbols) {
		const e = store[sym];
		if (e?.rows?.length) daily[sym] = e.rows.map(unpack);
		if (isStale(sym, market.lastCompletedSession)) stale[sym] = e?.lastDate ?? null;
	}
	return {
		daily,
		stale
	};
}
function refreshStockDaily(symbols, { priority = [] } = {}) {
	wanted = [...new Set(symbols)];
	priorityList = [...new Set(priority)];
	st.total = wanted.length;
	if (!loadTdKey()) {
		st.error = explainTdError(new TdError("no-key", ""));
		st.errorKind = "no-key";
		emit$1();
		return Promise.resolve();
	}
	loop ??= runLoop().finally(() => {
		loop = null;
	});
	return loop;
}
async function runLoop() {
	await ensureStore();
	st.refreshing = true;
	st.error = null;
	st.errorKind = null;
	emit$1();
	let retriedBlocked = false;
	try {
		for (;;) {
			const market = usMarketStatus();
			const now = Date.now();
			const todo = [...priorityList.filter((s) => wanted.includes(s)), ...wanted.filter((s) => !priorityList.includes(s))].filter((s) => isStale(s, market.lastCompletedSession) && !(notFound[s] && now - notFound[s] < NOT_FOUND_MS));
			st.pending = todo;
			emit$1();
			if (!todo.length) break;
			const part = todo.slice(0, 7);
			const full = part.filter((s) => (store[s]?.rows?.length ?? 0) < FULL_BARS);
			const top = part.filter((s) => !full.includes(s));
			const results = [];
			if (full.length) results.push(await tdTimeSeries(full, { outputsize: 400 }));
			if (top.length) results.push(await tdTimeSeries(top, { outputsize: 10 }));
			let fatal = null, blocked = null, progressed = false;
			for (const { data, errors } of results) {
				for (const [sym, rows] of Object.entries(data)) {
					merge(sym, rows, market);
					progressed = true;
				}
				for (const [sym, err] of Object.entries(errors)) if (err.kind === "not-found" || err.kind === "plan") notFound[sym] = Date.now();
				else if ([
					"bad-key",
					"day-limit",
					"no-key"
				].includes(err.kind)) fatal = err;
				else if (err.kind === "blocked" || err.kind === "timeout") blocked = err;
			}
			await persist();
			st.lastRefresh = Date.now();
			emit$1();
			if (fatal) {
				st.error = explainTdError(fatal);
				st.errorKind = fatal.kind;
				break;
			}
			if (blocked && !progressed) {
				if (retriedBlocked) {
					st.error = explainTdError(blocked);
					st.errorKind = blocked.kind;
					break;
				}
				retriedBlocked = true;
				await new Promise((r) => setTimeout(r, 6e4));
				continue;
			}
			for (const s of part) if (isStale(s, market.lastCompletedSession) && !results.some((r) => r.errors[s])) notFound[s] = Date.now() - NOT_FOUND_MS + 36e5;
		}
	} finally {
		st.refreshing = false;
		st.pending = store ? wanted.filter((s) => isStale(s, usMarketStatus().lastCompletedSession)) : [];
		emit$1();
	}
}
async function getStockQuotes(symbols, { maxAge = QUOTE_TTL } = {}) {
	const market = usMarketStatus();
	if (!market.open || !loadTdKey()) return {
		quotes: {},
		marketOpen: market.open,
		errors: {}
	};
	const now = Date.now();
	const syms = [...new Set(symbols)];
	const quotes = {}, errors = {};
	for (const s of syms.slice(MAX_QUOTES)) errors[s] = new TdError("minute-limit", "skipped");
	const need = [];
	for (const s of syms.slice(0, MAX_QUOTES)) {
		const c = quoteCache[s];
		if (c && now - c.at < Math.min(maxAge, QUOTE_TTL)) quotes[s] = c.quote;
		else need.push(s);
	}
	if (need.length && tdUsage().usedToday <= 700) {
		const res = await tdQuotes(need);
		for (const [s, q] of Object.entries(res.quotes)) {
			quoteCache[s] = {
				at: now,
				quote: q
			};
			quotes[s] = q;
		}
		Object.assign(errors, res.errors);
	}
	const anyOpen = Object.values(quotes).some((q) => q.isMarketOpen);
	return {
		quotes,
		marketOpen: Object.keys(quotes).length ? anyOpen || market.open : market.open,
		errors
	};
}
// src/desk/agents/briefing.js
function marketRegime(btcD1) {
	if (!btcD1 || btcD1.length < 60) return {
		phase: "unknown",
		momentum: "mixed"
	};
	const closes = btcD1.map((c) => c.close);
	const close = last(closes);
	const smaS = smaSeries(closes, 200);
	const sma200 = last(smaS);
	const ema50 = last(emaSeries(closes, 50));
	const ema20 = last(emaSeries(closes, 20));
	const anchor = sma200 ?? ema50;
	const smaPrev = smaS[smaS.length - 21];
	const anchorSlope = sma200 != null && smaPrev != null ? (sma200 - smaPrev) / smaPrev * 100 : null;
	const phase = close > anchor ? "bull" : anchorSlope == null || anchorSlope > 0 ? "correction" : "bear";
	let momentum = "mixed";
	if (close > ema50 && ema20 > ema50) momentum = "up";
	else if (close < ema50 && ema20 < ema50) momentum = "down";
	const n = closes.length;
	const ret = (b) => n > b ? (close / closes[n - 1 - b] - 1) * 100 : null;
	return {
		phase,
		momentum,
		close,
		sma200,
		ema50,
		ema20,
		anchorSlope,
		anchorLabel: sma200 ? "200-day average" : "50-day average",
		distAnchorPct: (close - anchor) / anchor * 100,
		ret7: ret(7),
		ret30: ret(30)
	};
}
var BULLISH = [
	["surge", 2],
	["soar", 2],
	["rally", 2],
	["rallies", 2],
	["record high", 3],
	["all-time high", 3],
	["breakout", 1],
	["bullish", 2],
	["gains", 1],
	["jumps", 2],
	["climbs", 1],
	["rebound", 2],
	["recover", 1],
	["approval", 2],
	["approves", 2],
	["approved", 2],
	["inflows", 2],
	["adoption", 1],
	["rate cut", 2],
	["cuts rates", 2],
	["buys", 1],
	["accumulat", 1],
	["upgrade", 1],
	["partnership", 1],
	["etf launch", 2],
	["strategic reserve", 2],
	["eases", 1]
];
var BEARISH = [
	["crash", 3],
	["plunge", 3],
	["plummet", 3],
	["tumble", 2],
	["slump", 2],
	["sell-off", 2],
	["selloff", 2],
	["dump", 2],
	["bearish", 2],
	["falls", 1],
	["drops", 1],
	["slides", 1],
	["sinks", 2],
	["liquidat", 2],
	["hack", 3],
	["exploit", 3],
	["stolen", 3],
	["lawsuit", 2],
	["sues", 2],
	["charged", 2],
	["fraud", 3],
	["ban", 2],
	["crackdown", 2],
	["outflows", 2],
	["bankrupt", 3],
	["insolven", 3],
	["collapse", 3],
	["rate hike", 2],
	["recession", 2],
	["tariff", 1],
	["war", 1],
	["delist", 2],
	["investigation", 1],
	["fear", 1],
	["capitulat", 2],
	["halts withdrawals", 3],
	["depeg", 3]
];
var STEMS = /* @__PURE__ */ new Set([
	"liquidat",
	"accumulat",
	"insolven",
	"capitulat",
	"recover"
]);
var toMatcher = ([w, v]) => {
	const esc = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const tail = STEMS.has(w) ? "" : "(?:s|es|ed|d|ing|ned)?(?![a-z])";
	return [
		w,
		v,
		new RegExp(`(?:^|[^a-z])${esc}${tail}`)
	];
};
var BULL_RX = BULLISH.map(toMatcher);
var BEAR_RX = BEARISH.map(toMatcher);
function scoreHeadline(title) {
	const t = String(title ?? "").toLowerCase();
	let score = 0;
	const hits = [];
	for (const [w, v, rx] of BULL_RX) if (rx.test(t)) {
		score += v;
		hits.push(`+${w}`);
	}
	for (const [w, v, rx] of BEAR_RX) if (rx.test(t)) {
		score -= v;
		hits.push(`-${w}`);
	}
	return {
		score: Math.max(-4, Math.min(4, score)),
		hits
	};
}
function newsTone(headlines, now) {
	const scored = (headlines ?? []).filter((h) => !h.time || now - h.time <= 864e5).map((h) => ({
		...h,
		...scoreHeadline(h.title)
	}));
	const flagged = scored.filter((h) => h.score !== 0);
	const tone = scored.length ? Math.round(scored.reduce((s, h) => s + h.score, 0) / (scored.length * 2) * 100) : 0;
	return {
		tone: Math.max(-100, Math.min(100, tone)),
		count: scored.length,
		bullish: flagged.filter((h) => h.score > 0).length,
		bearish: flagged.filter((h) => h.score < 0).length,
		headlines: scored
	};
}
function buildBriefing({ regime, breadth = null, fearGreed = null, news = null, balance = null, shortsEnabled = false, correctionLongs = false, now }) {
	const notes = [];
	let allowLong = regime.phase === "bull" || correctionLongs && regime.phase === "correction";
	let allowShort = regime.phase === "bear" && shortsEnabled;
	if (regime.phase === "unknown") notes.push("Not enough Bitcoin history to judge the market regime — standing aside.");
	else {
		const where = `Bitcoin is ${Math.abs(regime.distAnchorPct).toFixed(1)}% ${regime.phase === "bull" ? "above" : "below"} its ${regime.anchorLabel}`;
		if (regime.phase === "bull") notes.push(`${where}: uptrend regime — breakout longs are allowed.`);
		else if (regime.phase === "correction") notes.push(correctionLongs ? `${where}, which is still rising: a dip inside an uptrend — breakouts are allowed.` : `${where}, which is still rising: the uptrend is damaged but not reversed — standing aside.`);
		else notes.push(`${where}, which is falling: downtrend regime — buying is blocked. In tests on 2025–2026, every way of buying the dip tried here (oversold bounces, selling climaxes, support bounces, "cheap vs the 200-day average", coins that fell more than Bitcoin) lost money after fees in this kind of market.`);
	}
	if (regime.phase === "bull" && regime.momentum === "down") notes.push("Short-term Bitcoin momentum is down inside the larger uptrend — expect pullbacks.");
	if (regime.phase === "bear" && regime.momentum === "up") notes.push("Bitcoin is bouncing inside a larger downtrend — relief rallies can be sharp.");
	const tone = news?.tone ?? 0;
	if (news && tone <= -35 && allowLong) {
		allowLong = false;
		notes.push("Headlines are heavily negative — holding off on new longs until the tone settles.");
	}
	if (news && tone >= 35 && allowShort) {
		allowShort = false;
		notes.push("Headlines are heavily positive — holding off on new shorts until the tone settles.");
	}
	const parts = [];
	if (regime.phase !== "unknown") parts.push({
		name: "Bitcoin regime",
		value: regime.phase === "bull" ? 40 : -40
	});
	parts.push({
		name: "Bitcoin momentum",
		value: regime.momentum === "up" ? 20 : regime.momentum === "down" ? -20 : 0
	});
	if (breadth != null) parts.push({
		name: "Breadth",
		value: Math.round((breadth - .5) * 30)
	});
	if (fearGreed) parts.push({
		name: "Fear & Greed",
		value: Math.round((fearGreed.value - 50) / 50 * 10)
	});
	if (news) parts.push({
		name: "News tone",
		value: Math.round(tone / 100 * 15)
	});
	const score = Math.max(-100, Math.min(100, parts.reduce((s, p) => s + p.value, 0)));
	const stance = score >= 25 ? "Risk-on" : score <= -25 ? "Risk-off" : "Mixed";
	if (breadth != null) notes.push(`${Math.round(breadth * 100)}% of tracked coins are above their 50-day average.`);
	if (fearGreed) notes.push(`Fear & Greed index: ${fearGreed.value} (${fearGreed.label}).`);
	if (news) notes.push(`${news.count} headlines in the last 24h: ${news.bullish} positive, ${news.bearish} negative.`);
	return {
		time: now,
		regime,
		breadth,
		fearGreed,
		news,
		balance,
		score,
		stance,
		parts,
		allowLong,
		allowShort,
		shortsEnabled,
		notes,
		directive: `Scout: ${allowLong ? "look for long breakouts" : allowShort ? "look for short breakdowns" : "no new trades — keep the saved list current and stay in cash"}.`
	};
}
var DAY$2 = 864e5;
function zoneAt(read, price) {
	const tol = read.d1.atr;
	return read.d1.levels.filter((z) => Math.abs(z.price - price) <= tol).sort((a, b) => b.strength - a.strength)[0] ?? null;
}
function describeLines(read) {
	const d = read.d1;
	const out = [];
	const sup = nearestBelow(d.levels, read.price), res = nearestAbove(d.levels, read.price);
	if (res) out.push(`Resistance zone ${fmt(res.price)} (${res.touches} touches)`);
	if (sup) out.push(`Support zone ${fmt(sup.price)} (${sup.touches} touches)`);
	if (d.resistance) out.push(`${d.resistance.slope < 0 ? "Falling" : "Rising"} trendline over the highs at ${fmt(d.resistance.valueNow)}${d.resistance.brokenAt != null ? " — broken" : ""}`);
	if (d.support) out.push(`${d.support.slope > 0 ? "Rising" : "Falling"} trendline under the lows at ${fmt(d.support.valueNow)}${d.support.brokenAt != null ? " — broken" : ""}`);
	if (d.shape) out.push(`Shape: ${d.shape.name}`);
	if (d.structure.trend !== "unknown") out.push(`Swing structure: ${d.structure.trend === "up" ? "higher highs & higher lows" : d.structure.trend === "down" ? "lower highs & lower lows" : "mixed (range)"}`);
	return out;
}
function fmt(p) {
	if (p == null) return "—";
	if (p >= 1e3) return p.toFixed(0);
	if (p >= 1) return p.toFixed(2);
	if (p >= .01) return p.toFixed(4);
	return p.toPrecision(3);
}
function indicatorSnapshot(read) {
	const d = read.d1;
	return {
		rsi: d.rsi,
		macd: d.macd?.status ?? null,
		volRatio: d.volRatio,
		adx: d.adx,
		atrPct: d.atrPct,
		bbwRank: d.bbwRankBefore,
		trend: d.trend
	};
}
function reclaim(d, brief) {
	return brief.allowLong && brief.breadth >= .5 && (brief.fearGreed?.value ?? 50) < 80 && d.trend === "up" && d.ret30 > 0 && d.bar.low < d.ema20 && d.bar.close > d.ema20 && d.bar.close <= d.rangeHigh && d.bar.close > d.prevClose && d.ibs >= .75 && d.volRatio >= 1.2 && d.bar.close - d.ema20 <= d.atr;
}
function scout({ sym, read, brief, now }) {
	const base = {
		sym,
		time: now,
		price: read?.price ?? null,
		indicators: read ? indicatorSnapshot(read) : null,
		lines: read ? describeLines(read) : []
	};
	if (!read) return {
		...base,
		verdict: "PASS",
		reason: "Not enough price history"
	};
	const d = read.d1;
	const close = d.bar.close;
	const brokeUp = close > d.rangeHigh && close > d.ema50;
	const brokeDown = close < d.rangeLow && close < d.ema50;
	if (brokeUp || brokeDown) {
		const dir = brokeUp ? 1 : -1;
		const level = brokeUp ? d.rangeHigh : d.rangeLow;
		const allowed = dir > 0 ? brief.allowLong : brief.allowShort;
		const what = `Daily close ${brokeUp ? "above" : "below"} the 20-day range ${brokeUp ? "high" : "low"} at ${fmt(level)}`;
		if (!allowed) {
			const why = dir < 0 && !brief.shortsEnabled ? "a short signal, but paper shorts are switched off" : `but the Briefing is not allowing ${dir > 0 ? "longs" : "shorts"} in this market regime`;
			return {
				...base,
				verdict: "PASS",
				dir,
				level,
				reason: `${what} — ${why}`
			};
		}
		return {
			...base,
			verdict: "OPEN",
			dir,
			level,
			setup: brokeUp ? "breakout" : "breakdown",
			reason: what
		};
	}
	if (reclaim(d, brief)) return {
		...base,
		verdict: "WATCH",
		dir: 1,
		level: d.ema20,
		setup: "reclaim",
		reason: `Recovered the 20-day EMA on ${d.volRatio.toFixed(1)}× volume. Closed in the top quarter of the day.`,
		trigger: `daily breakout above ${fmt(d.rangeHigh)} for normal entry`,
		expires: now + DAY$2
	};
	const reach = Math.max(d.atr, .04 * close);
	if (brief.allowLong && close > d.ema50 && d.rangeHigh - close <= reach) return {
		...base,
		verdict: "WATCH",
		dir: 1,
		level: d.rangeHigh,
		setup: "breakout",
		reason: `${((d.rangeHigh / close - 1) * 100).toFixed(1)}% below its 20-day range high`,
		trigger: `a daily close above ${fmt(d.rangeHigh)}`,
		expires: now + 7 * DAY$2
	};
	if (brief.allowShort && close < d.ema50 && close - d.rangeLow <= reach) return {
		...base,
		verdict: "WATCH",
		dir: -1,
		level: d.rangeLow,
		setup: "breakdown",
		reason: `${((1 - d.rangeLow / close) * 100).toFixed(1)}% above its 20-day range low`,
		trigger: `a daily close below ${fmt(d.rangeLow)}`,
		expires: now + 7 * DAY$2
	};
	return {
		...base,
		verdict: "PASS",
		reason: "Price is mid-range — no line in play"
	};
}
// src/desk/agents/stocks.js
var STOCK_PARAMS = {
	rangeDays: 50,
	exitDays: 20,
	baseMaxDepthPct: 30,
	stopAtr: 2,
	maxStopPct: 8,
	skipIfAtrPct: 10,
	maxChasePct: 5,
	maxChaseAtr: 1,
	max5dRunAtr: 3,
	near52wHighPct: 15,
	above52wLowPct: 30,
	rsMinPct: 70,
	volConfirm: 1.25,
	trailAtr: 3,
	breakevenR: 1,
	watchReachAtr: 1,
	dipEnabled: true,
	dipRsiMax: 10,
	dipLimitPct: 1,
	dipStopAtr: 3,
	dipMaxHoldDays: 14
};
var DAY$1 = 864e5;
var read = (m) => readChart(m.d1, null, {
	rangeDays: STOCK_PARAMS.rangeDays,
	exitDays: STOCK_PARAMS.exitDays
});
function ret(candles, n) {
	if (!candles || candles.length <= n) return null;
	const a = candles[candles.length - 1 - n].close;
	return (candles[candles.length - 1].close / a - 1) * 100;
}
function rsScore(candles) {
	const r = [
		63,
		126,
		189,
		252
	].map((n) => ret(candles, n));
	if (r[0] == null) return null;
	const w = [
		.4,
		.2,
		.2,
		.2
	];
	let s = 0, tw = 0;
	r.forEach((v, i) => {
		if (v != null) {
			s += v * w[i];
			tw += w[i];
		}
	});
	return tw ? s / tw : null;
}
function trendState(candles) {
	if (!candles || candles.length < 60) return null;
	const closes = candles.map((c) => c.close);
	const close = last(closes);
	const s50 = last(smaSeries(closes, 50)), s200 = last(smaSeries(closes, 200));
	return {
		close,
		s50,
		s200,
		up: s50 != null && s200 != null && close > s50 && s50 > s200,
		above200: s200 != null && close > s200
	};
}
function trendTemplate(d) {
	const P = STOCK_PARAMS;
	const c = d.bar.close;
	const checks = {
		above150and200: d.sma150 != null && d.sma200 != null && c > d.sma150 && c > d.sma200,
		ma150over200: d.sma150 != null && d.sma200 != null && d.sma150 > d.sma200,
		rising200: d.sma200 != null && d.sma200Prev != null && d.sma200 > d.sma200Prev,
		ma50overLong: d.sma50 != null && d.sma150 != null && d.sma50 > d.sma150 && d.sma50 > d.sma200,
		above50: d.sma50 != null && c > d.sma50,
		offLow: d.low52 > 0 && c >= d.low52 * (1 + P.above52wLowPct / 100),
		nearHigh: d.high52 > 0 && c >= d.high52 * (1 - P.near52wHighPct / 100)
	};
	return {
		...checks,
		ok: Object.values(checks).every(Boolean)
	};
}
function templateMisses(tt) {
	return [
		!tt.above150and200 && "below its 150/200-day averages",
		!tt.ma150over200 && "150-day average under the 200-day",
		!tt.rising200 && "200-day average not rising",
		!tt.ma50overLong && "50-day average not leading",
		!tt.above50 && "below its 50-day average",
		!tt.nearHigh && `more than ${STOCK_PARAMS.near52wHighPct}% under its 52-week high`,
		!tt.offLow && "too close to its 52-week low"
	].filter(Boolean);
}
function brief({ group, reads, now, balance }) {
	const market = marketRegime(group.regimeD1);
	const marketOk = market.phase === "bull" && (market.anchorSlope == null || market.anchorSlope >= 0);
	const sector = group.sectorD1 ? marketRegime(group.sectorD1) : null;
	const sectorTrend = trendState(group.sectorD1);
	const rs3m = group.sectorD1 && group.regimeD1 ? (ret(group.sectorD1, 63) ?? 0) - (ret(group.regimeD1, 63) ?? 0) : null;
	const gauge = group.gauge ? trendState(group.gaugeD1) : null;
	const valid = Object.values(reads).filter(Boolean);
	const breadth = valid.length ? valid.filter((r) => r.d1.bar.close > r.d1.ema50).length / valid.length : null;
	const news = group.headlines ? newsTone(group.headlines, now) : null;
	const etf = group.benchmark ?? "the sector ETF";
	const notes = [];
	const gates = [];
	if (market.phase === "unknown") gates.push("not enough S&P 500 history");
	else if (marketOk) notes.push(`The S&P 500 (SPY) is ${Math.abs(market.distAnchorPct).toFixed(1)}% above a rising 200-day average: stock market uptrend.`);
	else {
		notes.push(`The S&P 500 (SPY) is ${market.phase === "bull" ? "above a flat or falling" : `${Math.abs(market.distAnchorPct).toFixed(1)}% below its`} 200-day average: no new stock buys.`);
		gates.push("S&P 500 not in an uptrend");
	}
	if (!sectorTrend) {
		notes.push(`${etf} data is not loaded yet.`);
		gates.push(`${etf} not loaded`);
	} else if (sectorTrend.up && (rs3m == null || rs3m > 0)) notes.push(`${etf} is in an uptrend (above its 50-day, 50-day above 200-day) and beat the S&P 500 by ${rs3m?.toFixed(1)} points over 3 months — a leading sector.`);
	else {
		if (!sectorTrend.up) gates.push(`${etf} not in an uptrend`);
		if (rs3m != null && rs3m <= 0) gates.push(`${etf} lagging the S&P 500`);
		notes.push(`${etf} ${sectorTrend.up ? "is trending up" : "is not in an uptrend"}${rs3m != null ? ` and ${rs3m >= 0 ? "beat" : "lagged"} the S&P 500 by ${Math.abs(rs3m).toFixed(1)} points over 3 months` : ""} — ${gates.length ? "not a leading sector right now" : "OK"}.`);
	}
	if (group.gauge === "QQQ" && gauge) {
		if (!gauge.above200) gates.push("Nasdaq-100 (QQQ) below its 200-day average");
		notes.push(`The Nasdaq-100 (QQQ) is ${gauge.above200 ? "above" : "below"} its 200-day average.`);
	}
	if (group.gauge === "USO" && gauge) notes.push(`Oil (USO fund) is ${gauge.close > gauge.s50 ? "above" : "below"} its 50-day average.`);
	if (breadth != null) notes.push(`${Math.round(breadth * 100)}% of the stocks tracked in this sector are above their 50-day average.`);
	if (news && news.count) notes.push(`${news.count} sector headlines in the last 24h: ${news.bullish} positive, ${news.bearish} negative.`);
	if (news && news.tone <= -35) gates.push("heavily negative sector headlines");
	if (group.riskMult && group.riskMult < 1) notes.push("Positions here are half size: FDA decisions and trial results can move these stocks sharply overnight.");
	if (group.marketOpen === false) notes.push("The US stock market is closed now; new buys wait for the next regular session.");
	notes.push("Earnings dates are not available on the free data plan, so the desk cannot yet avoid buying right before an earnings report.");
	const allowLong = gates.length === 0;
	const dipAllowed = STOCK_PARAMS.dipEnabled && !(news && news.tone <= -35);
	if (!allowLong && dipAllowed) notes.push("Breakouts are paused, but buying sharp pullbacks in stocks that are still above their 200-day average continues: in tests on 2022–2026 that setup made money with limit orders.");
	const parts = [
		{
			name: "S&P 500 trend",
			value: marketOk ? 35 : market.phase === "bear" ? -35 : -15
		},
		...sectorTrend ? [{
			name: `${etf} trend`,
			value: sectorTrend.up ? 25 : sector?.phase === "bear" ? -25 : -10
		}] : [],
		...rs3m != null ? [{
			name: "Sector vs market",
			value: Math.max(-15, Math.min(15, Math.round(rs3m)))
		}] : [],
		...breadth != null ? [{
			name: "Breadth",
			value: Math.round((breadth - .5) * 30)
		}] : [],
		...news ? [{
			name: "News tone",
			value: Math.round(news.tone / 100 * 15)
		}] : []
	];
	const score = Math.max(-100, Math.min(100, parts.reduce((s, p) => s + p.value, 0)));
	return {
		time: now,
		regime: market,
		sectorRegime: sector,
		breadth,
		fearGreed: null,
		news,
		balance,
		score,
		stance: score >= 25 ? "Risk-on" : score <= -25 ? "Risk-off" : "Mixed",
		parts,
		allowLong,
		dipAllowed,
		allowShort: false,
		shortsEnabled: false,
		notes,
		rs3m,
		gates,
		directive: allowLong ? `Scout: look for ${group.label} leaders breaking out to new highs${dipAllowed ? ", and sharp pullbacks in stocks above their 200-day average" : ""}.` : dipAllowed ? `Scout: no breakouts in ${group.label} (${gates.join("; ")}); look for sharp pullbacks in stocks still above their 200-day average.` : `Scout: no new buys in ${group.label} (${gates.join("; ")}) — keep the saved list current.`
	};
}
function trigger(d) {
	const c = d.bar.close;
	if (d.high52Prev > 0 && c > d.high52Prev) return {
		kind: "52w",
		level: d.high52Prev,
		text: `Daily close at a new 52-week high (above ${fmt(d.high52Prev)})`
	};
	const depth = d.rangeHigh > 0 ? (1 - d.low50 / d.rangeHigh) * 100 : 100;
	if (c > d.rangeHigh && depth <= STOCK_PARAMS.baseMaxDepthPct) return {
		kind: "base",
		level: d.rangeHigh,
		text: `Daily close above its ${d.rangeDays}-day base high at ${fmt(d.rangeHigh)} (base ${depth.toFixed(0)}% deep)`
	};
	return null;
}
function dipCandidateRsi(candles) {
	const P = STOCK_PARAMS;
	if (!P.dipEnabled || !candles || candles.length < 200) return null;
	const closes = candles.map((c) => c.close);
	const sma200 = last(smaSeries(closes, 200));
	const rsi2 = last(rsiSeries(candles, 2));
	return closes[closes.length - 1] > sma200 && rsi2 != null && rsi2 <= P.dipRsiMax ? rsi2 : null;
}
function dipSignal(d) {
	const P = STOCK_PARAMS;
	if (!P.dipEnabled || d.sma200 == null || d.rsi2 == null) return null;
	if (!(d.bar.close > d.sma200) || d.rsi2 > P.dipRsiMax) return null;
	const limit = d.bar.close * (1 - P.dipLimitPct / 100);
	return {
		level: limit,
		text: `2-day RSI ${d.rsi2.toFixed(0)} — a sharp pullback in a stock still above its 200-day average (${fmt(d.sma200)}); buy only if it trades down to ${fmt(limit)}`
	};
}
function scoutStock({ sym, read: r, brief: b, now, group }) {
	const dipOk = b.dipAllowed !== false;
	const base = {
		sym,
		time: now,
		price: r?.price ?? null,
		lines: r ? describeLines(r) : [],
		indicators: null
	};
	if (!r) return {
		...base,
		verdict: "PASS",
		reason: "Not enough price history yet"
	};
	const d = r.d1;
	const close = d.bar.close;
	base.indicators = {
		rsi: d.rsi,
		macd: d.macd?.status ?? null,
		volRatio: d.volRatio,
		adx: d.adx,
		atrPct: d.atrPct,
		bbwRank: d.bbwRankBefore,
		trend: d.trend
	};
	const breakout = scoutBreakout({
		sym,
		r,
		b,
		now,
		group,
		base,
		d,
		close
	});
	if (breakout.verdict === "OPEN") return breakout;
	const dip = dipOk ? dipSignal(d) : null;
	if (dip) return {
		...base,
		verdict: "OPEN",
		dir: 1,
		level: dip.level,
		setup: "dip",
		reason: dip.text
	};
	return breakout;
}
function scoutBreakout({ sym, b, now, group, base, d, close }) {
	const tt = trendTemplate(d);
	if (!tt.ok) return {
		...base,
		verdict: "PASS",
		reason: `Not a leader in an uptrend: ${templateMisses(tt).slice(0, 2).join(", ")}`
	};
	const rs = group.rsRank?.[sym];
	if (rs != null && rs < STOCK_PARAMS.rsMinPct) return {
		...base,
		verdict: "PASS",
		reason: `Relative strength only in the ${Math.round(rs)}th percentile (needs the top 30%)`
	};
	const t = trigger(d);
	if (t) {
		if (!b.allowLong) return {
			...base,
			verdict: "PASS",
			dir: 1,
			level: t.level,
			reason: `${t.text} — but the Briefing is not allowing buys in this sector right now`
		};
		return {
			...base,
			verdict: "OPEN",
			dir: 1,
			level: t.level,
			setup: t.kind === "52w" ? "52-week high" : "base breakout",
			reason: t.text
		};
	}
	const line = Math.min(d.high52Prev || 1e400, d.rangeHigh);
	if (b.allowLong && line - close <= STOCK_PARAMS.watchReachAtr * d.atr) return {
		...base,
		verdict: "WATCH",
		dir: 1,
		level: line,
		setup: "breakout",
		reason: `${((line / close - 1) * 100).toFixed(1)}% below its breakout line — a leader in an uptrend`,
		trigger: `a daily close above ${fmt(line)}`,
		expires: now + 7 * DAY$1
	};
	return {
		...base,
		verdict: "PASS",
		reason: "A leader in an uptrend, but not near a breakout line"
	};
}
function analyzeDip({ sym, read: r, candidate, livePrice, group, external }) {
	const P = STOCK_PARAMS;
	const d = r.d1;
	const close = d.bar.close;
	const limit = candidate.level;
	const low = external?.sessionLow?.[sym] ?? null;
	const open = external?.sessionOpen?.[sym] ?? null;
	let fill = low != null && low <= limit || livePrice != null && livePrice <= limit ? open != null && open <= limit ? open : limit : null;
	const bounced = fill != null && external?.liveSession && livePrice != null && livePrice > limit * (1 + P.dipLimitPct / 100);
	if (bounced) fill = null;
	const must = [], scored = [];
	const add = (list, name, pass, detail) => list.push({
		name,
		pass: !!pass,
		detail
	});
	add(must, "Uptrend intact", close > d.sma200, `Close ${fmt(close)} vs 200-day average ${fmt(d.sma200)}`);
	add(must, "Sharp pullback", d.rsi2 != null && d.rsi2 <= P.dipRsiMax, `2-day RSI ${d.rsi2?.toFixed(1)} (needs ${P.dipRsiMax} or less)`);
	add(must, "Price came down to the limit", fill != null, fill != null ? `Bought at ${fmt(fill)} (limit ${fmt(limit)})` : bounced ? `Touched ${fmt(limit)} earlier but is back at ${fmt(livePrice)} — not booking a late fill` : `Waiting for ${fmt(limit)} — last seen ${fmt(livePrice ?? close)}; the order lasts one session`);
	const entry = fill ?? limit;
	const stop = close - P.dipStopAtr * d.atr;
	add(must, "Stop below entry", stop < entry, `Stop ${fmt(stop)} (${P.dipStopAtr} ATR under the signal close)`);
	add(must, "Not collapsing", entry - stop >= d.atr && (low == null || low > stop), low != null && low <= stop ? `Already traded at ${fmt(low)}, through the stop ${fmt(stop)}` : `Entry ${fmt(entry)} is ${((entry - stop) / d.atr).toFixed(1)} daily ranges above the stop (needs at least 1)`);
	const stopPct = (entry - stop) / entry * 100;
	add(scored, "Above its 50-day average", d.sma50 != null && close > d.sma50, `50-day average ${fmt(d.sma50)}`);
	add(scored, "Room back to the 5-day average", d.sma5 != null && d.sma5 > entry, `5-day average ${fmt(d.sma5)} is ${d.sma5 ? ((d.sma5 / entry - 1) * 100).toFixed(1) : "—"}% above`);
	const rs = group.rsRank?.[sym] ?? null;
	if (rs != null) add(scored, "Relative strength", rs >= 50, `${Math.round(rs)}th percentile of the stocks the desk follows`);
	const passed = scored.filter((c) => c.pass).length;
	const failed = must.filter((c) => !c.pass);
	const approved = failed.length === 0;
	const waiting = !approved && !bounced && failed.every((c) => c.name === "Price came down to the limit");
	return {
		sym,
		time: candidate.time,
		dir: 1,
		decision: approved ? "BUY" : "REJECT",
		waiting,
		checklist: `${passed}/${scored.length}`,
		passed,
		total: scored.length,
		must,
		scored,
		rank: .3 + Math.max(0, P.dipRsiMax - (d.rsi2 ?? P.dipRsiMax)) / 100 + (rs ?? 0) / 1e3,
		setupLabel: "Dip in uptrend",
		plan: {
			sym,
			dir: 1,
			entry,
			stop,
			stopPct,
			exitRule: `Sell on a close back above the 5-day average, at the stop, or after ${P.dipMaxHoldDays} days`,
			exitLevel: d.sma5,
			feesR: 0,
			exitPlan: {
				type: "mean",
				ref: "sma5",
				maxHoldDays: P.dipMaxHoldDays
			}
		},
		summary: approved ? `Buy ${sym} on the dip at ${fmt(entry)}: ${candidate.reason.split(";")[0]}. Stop ${fmt(stop)} (${stopPct.toFixed(1)}% away); sell when it closes back above its 5-day average.` : waiting ? `Limit buy at ${fmt(limit)} waiting: ${sym} has not been seen trading down to it this session.` : `Not bought: ${failed.map((c) => c.name.toLowerCase()).join(", ")}.`
	};
}
function analyzeStock(args) {
	if (args.candidate.setup === "dip") return analyzeDip(args);
	return analyzeBreakout(args);
}
function analyzeBreakout({ sym, read: r, brief: b, candidate, livePrice, group }) {
	const P = STOCK_PARAMS;
	const d = r.d1;
	const close = d.bar.close;
	const price = livePrice ?? close;
	const level = candidate.level;
	const must = [], scored = [];
	const add = (list, name, pass, detail) => list.push({
		name,
		pass: !!pass,
		detail
	});
	const tt = trendTemplate(d);
	const rs = group.rsRank?.[sym] ?? null;
	add(must, "Market & sector", b.allowLong, b.allowLong ? `S&P 500 uptrend; ${group.benchmark} leading` : (b.gates ?? []).join("; "));
	add(must, "Closed through the line", close > level, `${candidate.reason}`);
	add(must, "Leader in an uptrend", tt.ok, tt.ok ? `All trend-template checks pass; ${((1 - close / d.high52) * 100).toFixed(1)}% below the 52-week high` : templateMisses(tt).join(", "));
	if (rs != null) add(must, "Relative strength", rs >= P.rsMinPct, `${Math.round(rs)}th percentile of the stocks the desk follows (needs ${P.rsMinPct}+)`);
	const pastLine = (price / level - 1) * 100;
	const pastAtr = (price - level) / d.atr;
	add(must, "In the buy zone", pastLine >= 0 && pastLine <= P.maxChasePct && pastAtr <= P.maxChaseAtr, `Price ${fmt(price)} is ${pastLine.toFixed(1)}% (${pastAtr.toFixed(2)} ATR) above the line — limit ${P.maxChasePct}% and ${P.maxChaseAtr} ATR`);
	const run5 = d.window.length > 6 ? (close - d.window[d.window.length - 6].close) / d.atr : 0;
	add(must, "Not overextended", run5 <= P.max5dRunAtr, `5-day move ${run5.toFixed(1)} ATR (limit ${P.max5dRunAtr})`);
	const atrStopPct = P.stopAtr * d.atr / price * 100;
	add(must, "Volatility is manageable", atrStopPct <= P.skipIfAtrPct, `${P.stopAtr} ATR = ${atrStopPct.toFixed(1)}% of the price (skip above ${P.skipIfAtrPct}%)`);
	const stopDist = Math.min(P.stopAtr * d.atr, price * P.maxStopPct / 100);
	const stopPct = stopDist / price * 100;
	add(scored, "Volume confirms", d.volRatio >= P.volConfirm, `Breakout-day volume ${d.volRatio.toFixed(1)}× the 20-day average`);
	const zone = zoneAt(r, level);
	add(scored, "Line quality", zone && zone.touches >= 2, zone ? `${zone.touches} swing touches near ${fmt(zone.price)}` : "A fresh high — no prior swing points at this level");
	add(scored, "Tight base before the move", d.bbwRankBefore <= 35, `Bollinger width in the ${Math.round(d.bbwRankBefore)}th percentile going in`);
	if (b.rs3m != null) add(scored, "Sector beats the market", b.rs3m > 0, `${group.benchmark} ${b.rs3m >= 0 ? "+" : ""}${b.rs3m.toFixed(1)} points vs SPY over 3 months`);
	add(scored, "Momentum (RSI)", d.rsi >= 55 && d.rsi <= 80, `Daily RSI ${d.rsi?.toFixed(0)}`);
	add(scored, "Swing structure", d.structure.trend === "up", d.structure.trend === "up" ? "Higher highs and higher lows" : "No clean higher-high sequence");
	const obstacle = nearestAbove(d.levels, price);
	const roomR = obstacle ? (obstacle.price - price) / stopDist : null;
	add(scored, "Room to run", roomR == null || roomR >= 1.5, obstacle ? `Next resistance ${fmt(obstacle.price)} is ${roomR.toFixed(1)}R away` : "Clear air above");
	if (group.gauge === "USO" && group.gaugeD1) {
		const g = trendState(group.gaugeD1);
		if (g) add(scored, "Oil price trend", g.close > g.s50, `USO ${g.close > g.s50 ? "above" : "below"} its 50-day average`);
	}
	if (b.news && b.news.count) add(scored, "Sector news tone", b.news.tone > -15, `24h headline tone ${b.news.tone >= 0 ? "+" : ""}${b.news.tone}`);
	const passed = scored.filter((c) => c.pass).length;
	const total = scored.length;
	const failed = must.filter((c) => !c.pass);
	const approved = failed.length === 0;
	const stop = price - stopDist;
	const rank = .5 * ((rs ?? 50) / 100) + .2 * ((group.sectorRank ?? 50) / 100) + .15 * Math.min(1, close / d.high52) + .15 * Math.min(d.volRatio / 2, 1);
	return {
		sym,
		time: candidate.time,
		dir: 1,
		decision: approved ? "BUY" : "REJECT",
		checklist: `${passed}/${total}`,
		passed,
		total,
		must,
		scored,
		rank,
		setupLabel: candidate.setup === "52-week high" ? "52-week-high breakout" : "Base breakout",
		plan: {
			sym,
			dir: 1,
			entry: price,
			stop,
			stopPct,
			exitRule: `Exit on a daily close below the ${d.exitDays}-day low; the stop moves to entry once up 1R and trails 3 ATR below the highest high`,
			exitLevel: d.exitLow,
			feesR: 0,
			trailAtr: P.trailAtr,
			breakevenR: P.breakevenR
		},
		summary: approved ? `Buy ${sym}: ${candidate.reason}. Stop ${fmt(stop)} (${stopPct.toFixed(1)}% away)${group.riskMult < 1 ? ", half size" : ""}.` : `Rejected: ${failed.map((c) => c.name.toLowerCase()).join(", ")} failed.`
	};
}
var STOCK_RULES = {
	read,
	brief,
	scout: scoutStock,
	analyze: analyzeStock
};
// src/desk/engine/waiting.js
var PRICE_CHECKS = /* @__PURE__ */ new Set([
	"Closed through the line",
	"Not chasing",
	"In the buy zone",
	"Price came down to the limit"
]);
var onlyPriceMissing = (a) => a.must.every((c) => c.pass || PRICE_CHECKS.has(c.name));
function waitingTrades({ results, account, livePrices = {}, analyzeAt, sizeOf }) {
	const out = [];
	const add = (r, a, { status, trigger, waitingFor, scout, since = null, expires = null }) => {
		const d = r.reads[a.sym].d1;
		const { sizeUsd, confirmed, riskMult, fees } = sizeOf(r, a);
		const dip = a.plan.exitPlan?.type === "mean";
		out.push({
			key: `${r.group.id}:${a.sym}:${d.bar.time}`,
			sym: a.sym,
			sector: r.group.id,
			sectorLabel: r.group.label,
			asset: r.group.kind,
			dir: a.dir,
			setup: a.setupLabel ?? (a.dir > 0 ? "Breakout" : "Breakdown"),
			status,
			trigger,
			waitingFor,
			price: livePrices[a.sym] ?? null,
			lastClose: d.bar.close,
			signalBar: d.bar.time,
			sizeUsd,
			shares: sizeUsd / a.plan.entry,
			confirmed,
			riskMult,
			fees,
			plan: {
				sym: a.sym,
				dir: a.dir,
				entry: a.plan.entry,
				stop: a.plan.stop,
				stopPct: a.plan.stopPct,
				stopDist: Math.abs(a.plan.entry - a.plan.stop),
				stopFixed: dip,
				trailAtr: a.plan.trailAtr ?? null,
				breakevenR: a.plan.breakevenR ?? null,
				target: a.plan.target ?? null,
				exitPlan: a.plan.exitPlan ?? null,
				exitLevel: a.plan.exitLevel ?? null,
				exitRule: a.plan.exitRule ?? null
			},
			checklist: a.checklist,
			scored: a.scored,
			must: a.must.map((c) => !c.pass && PRICE_CHECKS.has(c.name) ? {
				...c,
				waiting: true
			} : c),
			reason: scout?.reason ?? null,
			note: a.note ?? null,
			since,
			expires,
			indicators: {
				rsi: d.rsi,
				volRatio: d.volRatio,
				adx: d.adx,
				atrPct: d.atrPct,
				ret30: d.ret30,
				ema50: d.ema50,
				high52: d.high52 ?? null
			}
		});
	};
	for (const r of results) {
		const scoutOf = Object.fromEntries(r.scouts.map((s) => [s.sym, s]));
		for (const a of r.analyses) {
			if (a.sizeUsd || account.positions[a.sym]) continue;
			if (account.signals?.[a.sym] === r.reads[a.sym].d1.bar.time) continue;
			if (a.decision !== "REJECT") add(r, a, {
				status: "ready",
				trigger: a.plan.entry,
				scout: scoutOf[a.sym],
				waitingFor: (a.note ?? "the next scan").replace(/^Approved but not taken: /, "").replace(/^Approved — /, "")
			});
			else if (a.plan.exitPlan?.type === "mean" && onlyPriceMissing(a)) add(r, a, {
				status: "price",
				trigger: scoutOf[a.sym].level,
				scout: scoutOf[a.sym],
				waitingFor: "the price to dip to the limit"
			});
		}
		for (const s of Object.values(r.watch)) {
			if (account.positions[s.sym]) continue;
			const d = r.reads[s.sym].d1;
			let level = s.level;
			if (s.setup === "reclaim") {
				level = d.rangeHigh;
				if (level - d.bar.close > Math.max(d.atr, .04 * d.bar.close)) continue;
			}
			const a = analyzeAt(r, {
				...s,
				level,
				setup: "breakout"
			}, level);
			if (!onlyPriceMissing(a)) continue;
			add(r, a, {
				status: "close",
				trigger: level,
				scout: s,
				since: s.since,
				expires: s.expires,
				waitingFor: `a daily close ${s.dir > 0 ? "above" : "below"} the line`
			});
		}
	}
	const gap = (o) => o.status === "ready" ? -1 : Math.abs(o.trigger / (o.price ?? o.lastClose) - 1);
	return out.sort((x, y) => gap(x) - gap(y));
}
// src/desk/agents/analyst.js
var ANALYST_DEFAULTS = {
	stopAtr: 3,
	minStopPct: 5.5,
	maxStopPct: 25,
	maxChaseAtr: 1
};
function analyze({ sym, read, brief, candidate, btcRead = null, fees, livePrice = null, config = ANALYST_DEFAULTS }) {
	const d = read.d1;
	const dir = candidate.dir;
	const long = dir > 0;
	const close = d.bar.close;
	const price = livePrice ?? close;
	const level = candidate.level;
	const roundTrip = (fees.taker * 2 + fees.slippage * 2) * 100;
	const must = [], scored = [];
	const add = (list, name, pass, detail) => list.push({
		name,
		pass: !!pass,
		detail
	});
	add(must, "Market regime", long ? brief.allowLong : brief.allowShort, `Bitcoin ${brief.regime.phase === "bull" ? "above" : "below"} its ${brief.regime.anchorLabel ?? "long-term average"} → ${brief.regime.phase === "bull" ? "longs" : "shorts"} only`);
	add(must, "Closed through the line", long ? close > level : close < level, `Daily close ${fmt(close)} vs ${long ? "range high" : "range low"} ${fmt(level)}`);
	add(must, "Trend filter", long ? close > d.ema50 : close < d.ema50, `Price ${long ? "above" : "below"} the 50-day EMA (${fmt(d.ema50)})`);
	const stopDist = config.stopAtr * d.atr;
	const stopPct = stopDist / price * 100;
	add(must, "Fees are affordable", stopPct >= config.minStopPct, `Risk per unit ${stopPct.toFixed(1)}% vs ${roundTrip.toFixed(1)}% round-trip cost — fees are ${(roundTrip / stopPct).toFixed(2)}R`);
	add(must, "Volatility is sizeable", stopPct <= config.maxStopPct, `Stop distance ${stopPct.toFixed(1)}% (max ${config.maxStopPct}%)`);
	const chase = dir * (price - close) / d.atr;
	add(must, "Not chasing", chase <= config.maxChaseAtr && dir * (price - level) > 0, `Live price ${fmt(price)} is ${chase.toFixed(2)} ATR past the signal close and ${dir * (price - level) > 0 ? "still beyond" : "back inside"} the line`);
	const zone = zoneAt(read, level);
	add(scored, "Line quality", zone && zone.touches >= 3, zone ? `${zone.touches} swing touches at ${fmt(zone.price)}${zone.roleReversal ? ", acted as both support and resistance" : ""}` : "No clustered swing points at the line");
	const st = d.structure.trend;
	add(scored, "Daily swing structure", long ? st === "up" : st === "down", st === "up" ? "Higher highs and higher lows" : st === "down" ? "Lower highs and lower lows" : "Mixed — no clean sequence");
	if (read.h4) {
		const s4 = read.h4.structure.trend;
		add(scored, "4-hour structure", long ? s4 === "up" : s4 === "down", s4 === "up" ? "Higher highs and higher lows on 4H" : s4 === "down" ? "Lower highs and lower lows on 4H" : "Mixed on 4H");
	}
	const tl = long ? d.resistance : d.support;
	const brokeTrendline = tl && tl.brokenAt != null && d.window.length - 1 - tl.brokenAt <= 5 && (long ? tl.slope <= 0 : tl.slope >= 0);
	const riding = long ? d.support && d.support.brokenAt == null && d.support.slope > 0 : d.resistance && d.resistance.brokenAt == null && d.resistance.slope < 0;
	add(scored, "Trendline", brokeTrendline || riding, brokeTrendline ? `Just closed through a ${tl.touches}-touch ${long ? "falling" : "rising"} trendline` : riding ? `Riding an intact ${long ? "rising" : "falling"} trendline` : "No supporting trendline");
	add(scored, "Volume expansion", d.volRatio >= 1.5, `Breakout-day volume ${d.volRatio.toFixed(1)}× the 20-day average`);
	add(scored, "Coiled before the move", d.bbwRankBefore <= 35, `Bollinger width was in the ${Math.round(d.bbwRankBefore)}th percentile going in`);
	add(scored, "Momentum (RSI)", long ? d.rsi >= 55 && d.rsi <= 80 : d.rsi <= 45 && d.rsi >= 20, `Daily RSI ${d.rsi?.toFixed(0)}`);
	if (d.macd) add(scored, "Momentum (MACD)", long ? d.macd.status === "bullish" : d.macd.status === "bearish", `MACD is ${d.macd.status}${d.macd.isHistogramRising ? ", histogram rising" : ""}`);
	add(scored, "Trend strength (ADX)", d.adx != null && d.adxPrev != null && d.adx > d.adxPrev, `ADX ${d.adx?.toFixed(0)} ${d.adx > d.adxPrev ? "rising" : "not rising"}`);
	if (btcRead && sym !== "BTC" && d.ret30 != null && btcRead.d1.ret30 != null) {
		const rs = d.ret30 - btcRead.d1.ret30;
		add(scored, "Relative strength vs Bitcoin", long ? rs > 0 : rs < 0, `30-day return ${rs >= 0 ? "+" : ""}${rs.toFixed(1)}% vs BTC`);
	}
	const obstacle = long ? nearestAbove(d.levels, price) : nearestBelow(d.levels, price);
	const roomR = obstacle ? Math.abs(obstacle.price - price) / stopDist : null;
	add(scored, "Room to run", roomR == null || roomR >= 1.5, obstacle ? `Next ${long ? "resistance" : "support"} zone ${fmt(obstacle.price)} is ${roomR.toFixed(1)}R away` : `No ${long ? "resistance" : "support"} zone ahead in the last 150 days`);
	if (d.shape) add(scored, "Chart shape", long ? d.shape.bias !== "bearish" : d.shape.bias !== "bullish", d.shape.name);
	if (brief.breadth != null) add(scored, "Breadth", long ? brief.breadth >= .6 : brief.breadth <= .4, `${Math.round(brief.breadth * 100)}% of coins above their 50-day average`);
	if (brief.news) add(scored, "News tone", long ? brief.news.tone > -15 : brief.news.tone < 15, `24h headline tone ${brief.news.tone >= 0 ? "+" : ""}${brief.news.tone}`);
	const passed = scored.filter((c) => c.pass).length;
	const total = scored.length;
	const checklist = `${passed}/${total}`;
	const failed = must.filter((c) => !c.pass);
	const approved = failed.length === 0;
	const stop = price - dir * stopDist;
	const plan = {
		sym,
		dir,
		entry: price,
		stop,
		stopPct,
		exitRule: `Exit on a daily close ${long ? "below" : "above"} the 10-day ${long ? "low" : "high"}, or the stop`,
		exitLevel: long ? d.exitLow : d.exitHigh,
		feesR: roundTrip / stopPct
	};
	return {
		sym,
		time: candidate.time,
		dir,
		decision: approved ? long ? "BUY" : "SHORT" : "REJECT",
		checklist,
		passed,
		total,
		must,
		scored,
		plan,
		summary: approved ? `${long ? "Buy" : "Short"} ${sym}: ${candidate.reason}. Stop ${fmt(stop)} (${stopPct.toFixed(1)}% away), trail with the 10-day ${long ? "low" : "high"}.` : `Rejected: ${failed.map((c) => c.name.toLowerCase()).join(", ")} failed.`
	};
}
// src/desk/radar.js
var clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
var lin = (v, at0, at100) => v == null ? null : clamp((v - at0) / (at100 - at0) * 100);
function radarEntry(sym, read, benchRead = null) {
	if (!read) return null;
	const d = read.d1;
	const sup = nearestBelow(d.levels, read.price);
	const supAtr = sup && d.atr ? (read.price - sup.price) / d.atr : null;
	const rel = (k) => benchRead && d[k] != null && benchRead.d1[k] != null ? d[k] - benchRead.d1[k] : null;
	const rs20 = rel("ret20"), rs60 = rel("ret60");
	const parts = {
		stretch: lin(d.regZ20, 0, -3),
		oversold: d.rsi == null ? null : clamp(.6 * lin(d.rsi, 50, 20) + .4 * (lin(d.rsi2, 50, 5) ?? 0)),
		cheap: d.mayer == null ? null : clamp(.6 * lin(d.mayer, 1.05, .6) + .4 * (lin(d.drawdown52, -5, -60) ?? 0)),
		support: supAtr == null ? null : lin(supAtr, 3, 0),
		strength: rs20 == null && rs60 == null ? null : lin(.5 * (rs20 ?? rs60) + .5 * (rs60 ?? rs20), -5, 25)
	};
	const val = (k) => parts[k] ?? 0;
	const bargain = Math.round(.3 * val("stretch") + .25 * val("oversold") + .3 * val("cheap") + .15 * val("support"));
	return {
		sym,
		price: read.price,
		barTime: d.bar.time,
		bargain,
		leader: Math.round(parts.strength ?? 0),
		parts,
		facts: {
			regZ20: d.regZ20,
			rsi: d.rsi,
			rsi2: d.rsi2,
			mayer: d.mayer,
			drawdown52: d.drawdown52,
			support: sup?.price ?? null,
			supportTouches: sup?.touches ?? null,
			supAtr,
			rs20,
			rs60,
			trend: d.trend
		}
	};
}
function radarForGroup(reads, benchRead = null, benchSym = null, n = 5) {
	const rows = Object.entries(reads).map(([sym, r]) => radarEntry(sym, r, sym === benchSym ? null : benchRead)).filter(Boolean).map(({ parts, ...row }) => ({
		...row,
		parts,
		why: radarWhy({ facts: row.facts })
	}));
	return {
		benchmark: benchSym,
		bargains: [...rows].sort((a, b) => b.bargain - a.bargain).slice(0, n),
		leaders: rows.filter((r) => r.sym !== benchSym && r.facts.rs60 != null).sort((a, b) => b.leader - a.leader).slice(0, n)
	};
}
function radarWhy(row) {
	const f = row.facts, out = [];
	if (f.regZ20 != null && f.regZ20 <= -1) out.push(`${Math.abs(f.regZ20).toFixed(1)} std. errors below its 20-day trend line`);
	if (f.rsi != null && f.rsi <= 35) out.push(`RSI ${f.rsi.toFixed(0)}`);
	if (f.mayer != null && f.mayer < .95) out.push(`${((1 - f.mayer) * 100).toFixed(0)}% under its 200-day average`);
	if (f.drawdown52 != null && f.drawdown52 <= -25) out.push(`${Math.abs(f.drawdown52).toFixed(0)}% off its 1-year high`);
	if (f.supAtr != null && f.supAtr <= 1.5) out.push(`near support at ${f.support.toPrecision(4)} (${f.supportTouches} touches)`);
	if (f.rs60 != null && Math.abs(f.rs60) >= 5) out.push(`${f.rs60 >= 0 ? "+" : ""}${f.rs60.toFixed(0)} pts vs benchmark over 60 days`);
	return out.join(" · ") || "Nothing unusual";
}
// src/desk/pipeline.js
var DESK_CONFIG = {
	fees: DEFAULT_FEES,
	risk: DEFAULT_RISK,
	analyst: ANALYST_DEFAULTS,
	diverseSlot: false,
	testReclaims: false,
	allowShorts: false,
	correctionLongs: false,
	execute: true
};
var CRYPTO_RULES = {
	read: (m) => readChart(m.d1, m.h4 ?? null),
	brief: ({ group, reads, external, balance, config, now }) => {
		const valid = Object.values(reads).filter(Boolean);
		return buildBriefing({
			regime: marketRegime(group.regimeD1 ?? group.market.BTC?.d1),
			breadth: valid.length ? valid.filter((r) => r.d1.bar.close > r.d1.ema50).length / valid.length : null,
			fearGreed: external.fearGreed ?? null,
			news: group.headlines ? newsTone(group.headlines, now) : null,
			balance,
			shortsEnabled: !!config.allowShorts,
			correctionLongs: !!config.correctionLongs,
			now
		});
	},
	scout: ({ sym, read, brief, now }) => scout({
		sym,
		read,
		brief,
		now
	}),
	analyze: ({ sym, read, brief, candidate, reads, livePrice, group, config }) => analyze({
		sym,
		read,
		brief,
		candidate,
		btcRead: reads.BTC ?? null,
		fees: group.fees ?? config.fees,
		livePrice,
		config: group.analyst ?? config.analyst
	})
};
var RULES = {
	crypto: CRYPTO_RULES,
	stock: STOCK_RULES
};
var DAY = 864e5;
var MEAN_REFS = {
	sma5: {
		label: "5-day average",
		of: (d) => d.sma5
	},
	sma20: {
		label: "20-day average",
		of: (d) => d.sma20
	},
	reg20: {
		label: "20-day regression line",
		of: (d) => d.reg20Mid
	},
	ema20: {
		label: "20-day EMA",
		of: (d) => d.ema20
	}
};
function exitReason(pos, read) {
	const d = read.d1;
	const plan = pos.exitPlan ?? { type: "channel" };
	const c = d.bar.close;
	const held = Math.floor((d.bar.time - (pos.signalBar ?? pos.entryTime)) / DAY);
	if (plan.type === "mean") {
		const ref = MEAN_REFS[plan.ref] ?? MEAN_REFS.sma5;
		const v = ref.of(d);
		if (v != null && (pos.dir > 0 ? c >= v : c <= v)) return `Back at its ${ref.label}`;
	} else if (plan.type === "valuation") {
		if (d.mayer != null && d.mayer >= (plan.mayerExit ?? 1.1)) return `Valuation recovered (${d.mayer.toFixed(2)}× its 200-day average)`;
		if (plan.channelDays && d.exitLowPrev != null && c < d.exitLowPrev && held >= (plan.minHoldDays ?? 0)) return "Trailing channel exit";
	} else if (pos.dir > 0 ? c < d.exitLowPrev : c > d.exitHighPrev) return "Trailing channel exit";
	if (plan.maxHoldDays != null && held >= plan.maxHoldDays) return `Time limit (${plan.maxHoldDays} days)`;
	return null;
}
function analyzeGroup({ now, group, account, watch = {}, external = {}, livePrices = {}, prices = {}, config = DESK_CONFIG }) {
	const rules = RULES[group.kind] ?? CRYPTO_RULES;
	const reads = {};
	for (const [sym, m] of Object.entries(group.market)) reads[sym] = rules.read(m, group);
	const priceOf = (sym) => livePrices[sym] ?? reads[sym]?.price;
	const eq = equity(account, prices);
	const brief = rules.brief({
		group,
		reads,
		external,
		config,
		now,
		balance: {
			paper: {
				equity: eq,
				cash: account.cash
			},
			coinbase: external.coinbase ?? null
		}
	});
	brief.group = {
		id: group.id,
		label: group.label,
		kind: group.kind
	};
	const closed = [];
	for (const pos of Object.values(account.positions)) {
		if ((pos.sector ?? "crypto") !== group.id) continue;
		const r = reads[pos.sym];
		if (!r || pos.managedBar === r.d1.bar.time || r.d1.bar.time < pos.signalBar) continue;
		if (config.requireLivePrice && livePrices[pos.sym] == null) continue;
		pos.managedBar = r.d1.bar.time;
		if (!pos.exitPlan || pos.exitPlan.type === "channel") pos.meta.exitLevel = pos.dir > 0 ? r.d1.exitLow : r.d1.exitHigh;
		else if (pos.exitPlan.type === "mean") pos.meta.exitLevel = (MEAN_REFS[pos.exitPlan.ref] ?? MEAN_REFS.sma5).of(r.d1) ?? pos.meta.exitLevel;
		const reason = r.d1.bar.time > pos.signalBar ? exitReason(pos, r) : null;
		if (reason) closed.push(closePosition(account, pos.sym, priceOf(pos.sym), reason, now));
	}
	const scouts = [];
	for (const sym of Object.keys(group.market)) {
		const s = rules.scout({
			sym,
			read: reads[sym],
			brief,
			now,
			group
		});
		if (config.testReclaims && s.setup === "reclaim") s.verdict = "OPEN";
		s.held = !!account.positions[sym];
		s.sector = group.id;
		scouts.push(s);
	}
	const nextWatch = {};
	for (const s of scouts) {
		if (s.verdict !== "WATCH" || s.held) continue;
		const prev = watch[s.sym];
		const same = prev && prev.dir === s.dir;
		nextWatch[s.sym] = {
			...s,
			since: same ? prev.since : now,
			expires: same ? prev.expires : s.expires
		};
		if (nextWatch[s.sym].expires <= now) delete nextWatch[s.sym];
	}
	const analyses = [];
	for (const s of scouts) {
		if (s.verdict !== "OPEN" || s.held) continue;
		const a = rules.analyze({
			sym: s.sym,
			read: reads[s.sym],
			brief,
			candidate: s,
			reads,
			livePrice: priceOf(s.sym),
			group,
			config,
			external
		});
		if (s.setup === "reclaim") {
			a.riskMult = .5;
			a.setupLabel = "EMA recovery";
		}
		a.fromWatch = !!watch[s.sym];
		a.sector = group.id;
		a.asset = group.kind;
		a.rank = a.rank ?? a.passed / Math.max(1, a.total);
		analyses.push(a);
	}
	analyses.sort((x, y) => y.rank - x.rank);
	const benchSym = group.kind === "crypto" ? "BTC" : group.benchmark ?? null;
	return {
		brief,
		reads,
		scouts,
		analyses,
		closed,
		watch: nextWatch,
		radar: radarForGroup(reads, group.kind === "crypto" ? reads.BTC ?? null : group.sectorD1 ? readChart(group.sectorD1, null) : null, benchSym)
	};
}
function sizeOf({ account, prices, group, brief, read, a, config, extra = false }) {
	const fees = group.fees ?? config.fees;
	const confirmed = confirmedTrend(read.d1, brief, a);
	const riskMult = (extra ? .5 : 1) * (group.riskMult ?? 1) * (a.riskMult ?? 1);
	const invested = Object.values(account.positions).reduce((sum, p) => sum + p.qty * (prices[p.sym] ?? p.lastPrice ?? p.entry), 0);
	return {
		sizeUsd: budget({
			equity: equity(account, prices),
			cash: account.cash,
			invested,
			openRisk: openRiskUsd(account),
			entry: a.plan.entry,
			stop: a.plan.stop,
			rules: config.risk,
			costs: 2 * (fees.taker + fees.slippage),
			multiplier: riskMult * trendMultiplier(confirmed, config.risk),
			cap: Math.min(group.maxPositionPct ?? 1e400, config.risk.maxPositionPct)
		}),
		confirmed,
		riskMult,
		fees
	};
}
function executeApprovals({ now, account, results, livePrices = {}, prices = {}, holds = {}, config = DESK_CONFIG }) {
	account.signals ??= {};
	const pool = [];
	for (const { group, analyses, reads, brief } of results) for (const a of analyses) if (a.decision !== "REJECT") pool.push({
		a,
		group,
		brief,
		read: reads[a.sym]
	});
	pool.sort((x, y) => y.a.rank - x.a.rank);
	const opened = [];
	for (const { a, group, brief, read } of pool) {
		const bar = read.d1.bar.time;
		if (account.signals[a.sym] === bar) {
			a.note = "Already acted on this signal";
			continue;
		}
		if (!config.execute) {
			a.note = "Approved — auto-trading is paused, so nothing was opened";
			continue;
		}
		const hold = holds.all ?? holds.groups?.[group.id] ?? holds.syms?.[a.sym];
		if (hold) {
			a.note = `Approved but not taken: ${hold}`;
			continue;
		}
		if (config.requireLivePrice && livePrices[a.sym] == null) {
			a.note = "Approved but not taken: no live price right now — will re-check next run";
			continue;
		}
		const confirmed = confirmedTrend(read.d1, brief, a);
		const peers = Object.values(account.positions).filter((p) => p.sector === "crypto");
		const diversified = group.id === "crypto" && confirmed && peers.length === 2 && config.risk.maxPerSector === 2 && peers.every((p) => p.dir === 1 && !holds.syms?.[p.sym] && independent(read.d1.window, group.market[p.sym]?.d1));
		const extra = config.diverseSlot && diversified;
		const block = entryBlock(account, now, prices, extra ? {
			...config.risk,
			maxPerSector: 3
		} : config.risk, group.id);
		if (block) {
			a.note = `Approved but not taken: ${block}${diversified ? " · Lower correlation with both holdings (research only)" : ""}`;
			continue;
		}
		const { sizeUsd, riskMult, fees } = sizeOf({
			account,
			prices,
			group,
			brief,
			read,
			a,
			config,
			extra
		});
		const pos = openPosition(account, {
			sym: a.sym,
			dir: a.dir,
			entry: a.plan.entry,
			stop: a.plan.stop,
			sizeUsd,
			asset: group.kind,
			sector: group.id,
			trailAtr: a.plan.trailAtr ?? null,
			breakevenR: a.plan.breakevenR ?? null,
			target: a.plan.target ?? null,
			exitPlan: a.plan.exitPlan ?? null,
			meta: {
				confirmed,
				riskMult,
				extra,
				setup: a.setupLabel ?? (a.dir > 0 ? "Breakout" : "Breakdown"),
				checklist: a.checklist,
				summary: a.summary,
				exitLevel: a.plan.exitLevel,
				sectorLabel: group.label
			}
		}, now, fees);
		if (!pos) {
			a.note = "Approved but not taken: less than $10 of cash is available";
			continue;
		}
		pos.signalBar = bar;
		account.signals[a.sym] = bar;
		a.note = `Opened ${a.dir > 0 ? "long" : "short"} — $${sizeUsd.toFixed(0)}`;
		a.sizeUsd = sizeUsd;
		opened.push(pos);
	}
	return opened;
}
function runDesk({ now, account, groups, watch = {}, external = {}, livePrices = {}, holds = {}, config = DESK_CONFIG }) {
	const prices = {};
	for (const g of groups) for (const [sym, m] of Object.entries(g.market)) {
		const p = livePrices[sym] ?? m.d1[m.d1.length - 1]?.close;
		if (p != null) prices[sym] = p;
	}
	const results = groups.map((group) => ({
		group,
		...analyzeGroup({
			now,
			group,
			account,
			watch: watch[group.id] ?? {},
			external,
			livePrices,
			prices,
			config
		})
	}));
	const opened = executeApprovals({
		now,
		account,
		results,
		livePrices,
		prices,
		holds,
		config
	});
	markDay(account, now, prices);
	const waiting = waitingTrades({
		results,
		account,
		livePrices,
		analyzeAt: (r, candidate, price) => (RULES[r.group.kind] ?? CRYPTO_RULES).analyze({
			sym: candidate.sym,
			read: r.reads[candidate.sym],
			brief: r.brief,
			candidate,
			reads: r.reads,
			livePrice: price,
			group: r.group,
			config,
			external
		}),
		sizeOf: (r, a) => sizeOf({
			account,
			prices,
			group: r.group,
			brief: r.brief,
			read: r.reads[a.sym],
			a,
			config
		})
	});
	return {
		groups: results.map(({ group, brief, scouts, analyses, closed, watch: w, reads, radar }) => ({
			id: group.id,
			label: group.label,
			kind: group.kind,
			brief,
			scouts,
			analyses,
			closed,
			watch: w,
			reads,
			radar
		})),
		opened,
		waiting,
		closed: results.flatMap((r) => r.closed)
	};
}
var EXTRA_GAUGES = ["QQQ", "USO"];
var SECTORS = [
	{
		id: "crypto",
		label: "Crypto",
		kind: "crypto",
		benchmark: "BTC",
		symbols: DESK_SYMBOLS
	},
	{
		id: "pharma",
		label: "Pharma & Biotech",
		kind: "stock",
		benchmark: "XLV",
		riskMult: .5,
		symbols: [
			"LLY",
			"NVO",
			"JNJ",
			"MRK",
			"ABBV",
			"PFE",
			"AMGN",
			"GILD",
			"VRTX",
			"REGN",
			"BMY",
			"AZN",
			"MRNA",
			"BIIB",
			"ALNY"
		],
		keywords: [
			"pharma",
			"biotech",
			"drug",
			"fda",
			"trial",
			"vaccine",
			"obesity",
			"glp-1",
			"oncology",
			"therapy",
			"eli lilly",
			"pfizer",
			"merck",
			"novo nordisk",
			"moderna",
			"amgen",
			"gilead",
			"vertex",
			"regeneron",
			"abbvie",
			"astrazeneca",
			"johnson & johnson"
		]
	},
	{
		id: "ai",
		label: "AI",
		kind: "stock",
		benchmark: "SMH",
		gauge: "QQQ",
		symbols: [
			"NVDA",
			"MSFT",
			"GOOGL",
			"META",
			"AMD",
			"AVGO",
			"PLTR",
			"TSM",
			"ARM",
			"SMCI",
			"SNOW",
			"AI"
		],
		keywords: [
			"ai ",
			"artificial intelligence",
			"nvidia",
			"chip",
			"semiconductor",
			"gpu",
			"data center",
			"openai",
			"llm",
			"microsoft",
			"alphabet",
			"google",
			"meta",
			"amd",
			"broadcom",
			"palantir",
			"tsmc"
		]
	},
	{
		id: "science",
		label: "Science & Research",
		kind: "stock",
		benchmark: "XLV",
		symbols: [
			"TMO",
			"DHR",
			"A",
			"ILMN",
			"ISRG",
			"IONQ",
			"RGTI",
			"QBTS",
			"RKLB",
			"ASTS"
		],
		keywords: [
			"quantum",
			"genomic",
			"laboratory",
			"life science",
			"research",
			"space",
			"satellite",
			"rocket",
			"robotic surgery",
			"thermo fisher",
			"danaher",
			"illumina",
			"intuitive surgical",
			"ionq",
			"rocket lab"
		]
	},
	{
		id: "energy",
		label: "Oil & Gas",
		kind: "stock",
		benchmark: "XLE",
		gauge: "USO",
		symbols: [
			"XOM",
			"COP",
			"EOG",
			"OXY",
			"SLB",
			"EQT",
			"LNG",
			"KMI",
			"WMB",
			"DVN"
		],
		keywords: [
			"oil",
			"crude",
			"natural gas",
			"lng",
			"opec",
			"brent",
			"wti",
			"pipeline",
			"drilling",
			"refin",
			"exxon",
			"chevron",
			"conocophillips",
			"shale"
		]
	},
	{
		id: "power",
		label: "Electric & Utilities",
		kind: "stock",
		benchmark: "XLU",
		symbols: [
			"NEE",
			"DUK",
			"SO",
			"CEG",
			"VST",
			"AEP",
			"EXC",
			"D",
			"NRG",
			"GEV"
		],
		keywords: [
			"utility",
			"utilities",
			"electric",
			"power grid",
			"nuclear",
			"renewable",
			"solar",
			"wind power",
			"electricity",
			"nextera",
			"duke energy",
			"constellation",
			"vistra",
			"ge vernova"
		]
	},
	{
		id: "tech",
		label: "Tech",
		kind: "stock",
		benchmark: "XLK",
		gauge: "QQQ",
		symbols: [
			"AAPL",
			"AMZN",
			"ORCL",
			"CRM",
			"ADBE",
			"NFLX",
			"SHOP",
			"NOW",
			"INTU",
			"QCOM",
			"CSCO",
			"TSLA"
		],
		keywords: [
			"tech",
			"software",
			"cloud",
			"apple",
			"amazon",
			"oracle",
			"salesforce",
			"adobe",
			"netflix",
			"shopify",
			"servicenow",
			"qualcomm",
			"cisco",
			"tesla",
			"iphone"
		]
	}
];
var STOCK_SECTORS = SECTORS.filter((s) => s.kind === "stock");
function stockSymbols(enabled = null) {
	const set = /* @__PURE__ */ new Set(["SPY", ...EXTRA_GAUGES]);
	for (const s of STOCK_SECTORS) {
		if (enabled && enabled[s.id] === false) continue;
		set.add(s.benchmark);
		for (const sym of s.symbols) set.add(sym);
	}
	return [...set];
}
// src/desk/scan.js
var BRIEFING_MS = 36e5;
var LOG_MAX$1 = 150;
var STOCK_MIN_BARS = 200;
var MAX_STOCK_QUOTES = 6;
var dipRotation = 0;
var money$1 = (v) => `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
var labelOf = (id) => SECTORS.find((s) => s.id === id)?.label ?? id;
var dayOf = (t) => new Date(t).toISOString().slice(0, 10);
var PASSED_MAX = 300;
var PASSED_PER_SECTOR = 3;
function notePassed(passed, groups, account, now) {
	const seen = new Set(passed.map((p) => `${p.sector}:${p.sym}:${p.day}`));
	const add = [];
	for (const g of groups) for (const row of (g.radar?.bargains ?? []).slice(0, PASSED_PER_SECTOR)) {
		const day = new Date(row.barTime ?? now).toISOString().slice(0, 10);
		const key = `${g.id}:${row.sym}:${day}`;
		if (seen.has(key) || account.positions[row.sym] || !(row.price > 0)) continue;
		seen.add(key);
		add.push({
			sym: row.sym,
			sector: g.id,
			sectorLabel: g.label,
			day,
			time: now,
			price: row.price,
			score: row.bargain,
			why: row.why
		});
	}
	return add.length ? [...add, ...passed].slice(0, PASSED_MAX) : passed;
}
function percentiles(values) {
	const entries = Object.entries(values).filter(([, v]) => v != null);
	const sorted = entries.map(([, v]) => v).sort((a, b) => a - b);
	const out = {};
	for (const [k, v] of entries) {
		let below = 0;
		for (const x of sorted) if (x < v) below++;
		out[k] = sorted.length > 1 ? below / (sorted.length - 1) * 100 : 50;
	}
	return out;
}
async function scanDesk({ now, st, settings, forceBriefing = false, step = () => {}, followStocks = [], stockQuotes: withQuotes = true, loadStocks = refreshStockDaily }) {
	const sectorsOn = settings.sectors ?? {};
	if (forceBriefing || now - (st.external.fetchedAt ?? 0) >= BRIEFING_MS) {
		step("briefing", "Reading headlines, sentiment and balance");
		const [news, market, fearGreed, coinbase] = await Promise.all([
			fetchHeadlines().catch(() => ({
				headlines: [],
				sources: []
			})),
			fetchMarketHeadlines().catch(() => ({
				headlines: [],
				sources: []
			})),
			fetchFearGreed(),
			fetchCoinbaseBalance()
		]);
		st.external = {
			headlines: news.headlines,
			sources: news.sources,
			marketHeadlines: market.headlines,
			marketSources: market.sources,
			fearGreed,
			coinbase,
			fetchedAt: now
		};
	}
	const groups = [], placeholders = [], notices = [];
	const holds = {
		all: null,
		groups: {},
		syms: {}
	};
	const live = {};
	const cryptoMarket = {};
	if (sectorsOn.crypto !== false) {
		step("scout", "Checking crypto charts", {
			done: 0,
			total: DESK_SYMBOLS.length
		});
		const day = await loadDaily(DESK_SYMBOLS, now, (done, total) => {
			if (total) step("scout", `Downloading crypto charts (${total} out of date)`, {
				done,
				total
			});
		});
		const quotes = await loadPrices(DESK_SYMBOLS);
		for (const sym of DESK_SYMBOLS) {
			const closed = day.daily[sym];
			if (!closed || closed.length < 60) continue;
			cryptoMarket[sym] = { d1: closed };
			const fresh = quotes[sym] ?? day.forming[sym];
			if (fresh != null) live[sym] = fresh;
		}
		if (!cryptoMarket.BTC) {
			const why = day.errors.BTC ? explainMarketError(day.errors.BTC) : "Coinbase returned too little Bitcoin history.";
			placeholders.push({
				id: "crypto",
				status: "error",
				statusText: `Could not load Bitcoin's daily chart from Coinbase. ${why}`
			});
		} else {
			const lastErr = Object.values(day.errors).find((e) => e?.kind !== "not-listed");
			if (day.stale.BTC) {
				holds.groups.crypto = `crypto charts are out of date (latest ${dayOf(day.stale.BTC)})`;
				notices.push(`Coinbase has not provided the latest daily candles, so crypto is shown from saved charts up to ${dayOf(day.stale.BTC)} with no new crypto trades until they refresh.${lastErr ? ` ${explainMarketError(lastErr)}` : ""}`);
			} else {
				const staleSyms = Object.keys(day.stale).filter((s) => cryptoMarket[s]);
				for (const s of staleSyms) holds.syms[s] = `${s}'s daily chart is out of date (latest ${dayOf(day.stale[s])})`;
				const missing = Object.keys(day.errors).filter((s) => day.errors[s]?.kind !== "not-listed" && !cryptoMarket[s]);
				const affected = [.../* @__PURE__ */ new Set([...staleSyms, ...missing])];
				if (affected.length) notices.push(`${affected.length} coin${affected.length === 1 ? "" : "s"} could not be refreshed (${affected.slice(0, 6).join(", ")}${affected.length > 6 ? "…" : ""}) — no new trades on ${affected.length === 1 ? "it" : "them"}.`);
			}
			const need = new Set(Object.values(st.account.positions).filter((p) => (p.asset ?? "crypto") === "crypto").map((p) => p.sym));
			for (const [sym, m] of Object.entries(cryptoMarket)) {
				const r = readChart(m.d1);
				if (r && (r.d1.bar.close > r.d1.rangeHigh || r.d1.bar.close < r.d1.rangeLow)) need.add(sym);
			}
			const list = [...need].filter((s) => cryptoMarket[s]);
			step("analyst", `Loading 4-hour crypto charts for ${list.length} candidate${list.length === 1 ? "" : "s"}`);
			const h4 = await Promise.all(list.map((sym) => load4h(sym)));
			list.forEach((sym, i) => {
				if (!h4[i]) return;
				cryptoMarket[sym].h4 = closedOnly(h4[i], TF["4H"].ms, Math.min(now, h4[i].fetchedAt ?? now));
				if (live[sym] == null) live[sym] = h4[i][h4[i].length - 1].close;
			});
			if (!Object.keys(quotes).length) notices.push("Live crypto prices were unavailable this run. The desk will not open or close a trade without a fresh price.");
			groups.push({
				id: "crypto",
				label: "Crypto",
				kind: "crypto",
				benchmark: "BTC",
				market: cryptoMarket,
				headlines: st.external.headlines,
				fees: DESK_CONFIG.fees
			});
		}
	}
	const enabledStock = STOCK_SECTORS.filter((s) => sectorsOn[s.id] !== false);
	const mkt = usMarketStatus(now);
	const stockDaily = {};
	const stockQuotes = {};
	if (enabledStock.length) {
		if (!loadTdKey()) for (const s of enabledStock) placeholders.push({
			id: s.id,
			status: "no-key",
			statusText: "Add your free Twelve Data key on the Portfolio page so the desk can read stock charts."
		});
		else {
			step("scout", "Checking stock charts");
			const list = stockSymbols(sectorsOn);
			const heldStock = Object.values(st.account.positions).filter((p) => p.asset === "stock").map((p) => p.sym);
			const liveStock = followStocks;
			const priority = [
				"SPY",
				...EXTRA_GAUGES,
				...enabledStock.map((s) => s.benchmark),
				...heldStock,
				...liveStock
			];
			Promise.resolve(loadStocks(list, { priority })).catch(() => {});
			const { daily, stale } = await getStockDaily(list);
			Object.assign(stockDaily, daily);
			const rsRaw = {}, etfRaw = {};
			for (const s of enabledStock) {
				for (const sym of s.symbols) if (daily[sym]?.length >= 70) rsRaw[sym] = rsScore(daily[sym]);
				if (daily[s.benchmark]?.length >= 70) etfRaw[s.id] = rsScore(daily[s.benchmark]);
			}
			const rsRank = percentiles(rsRaw);
			const sectorRank = percentiles(etfRaw);
			const candidates = [];
			for (const s of enabledStock) for (const sym of s.symbols) {
				const c = daily[sym];
				if (!c || c.length < 60) continue;
				const prevHigh = Math.max(...c.slice(-51, -1).map((b) => b.high));
				if (c[c.length - 1].close > prevHigh) candidates.push(sym);
			}
			const dipList = [];
			for (const s of enabledStock) for (const sym of s.symbols) {
				const r = dipCandidateRsi(daily[sym]);
				if (r != null) dipList.push([sym, r]);
			}
			dipList.sort((a, b) => a[1] - b[1]);
			const top = dipList.slice(0, 2).map(([sym]) => sym);
			const rest = dipList.slice(2).map(([sym]) => sym);
			const off = rest.length ? dipRotation++ % rest.length : 0;
			const dips = [
				...top,
				...rest.slice(off),
				...rest.slice(0, off)
			];
			const quoteSyms = [.../* @__PURE__ */ new Set([...heldStock, ...liveStock])];
			for (let i = 0; quoteSyms.length < MAX_STOCK_QUOTES && (i < candidates.length || i < dips.length); i++) for (const sym of [candidates[i], dips[i]]) if (sym && !quoteSyms.includes(sym) && quoteSyms.length < MAX_STOCK_QUOTES) quoteSyms.push(sym);
			quoteSyms.splice(MAX_STOCK_QUOTES);
			if (withQuotes && mkt.open && quoteSyms.length) {
				step("analyst", `Getting live prices for ${quoteSyms.length} stock${quoteSyms.length === 1 ? "" : "s"}`);
				const q = await getStockQuotes(quoteSyms).catch(() => ({ quotes: {} }));
				for (const [sym, quote] of Object.entries(q.quotes ?? {})) if (quote?.price > 0 && quote.time != null && mkt.openedAt != null && quote.time >= mkt.openedAt) {
					live[sym] = quote.price;
					stockQuotes[sym] = quote;
				}
			}
			const staleStocks = Object.entries(stale).filter(([, d]) => d != null).map(([s]) => s);
			for (const s of staleStocks) holds.syms[s] = `${s}'s daily chart is not up to date yet`;
			for (const s of enabledStock) {
				const market = {};
				for (const sym of s.symbols) if (daily[sym]?.length >= STOCK_MIN_BARS) market[sym] = { d1: daily[sym] };
				const spy = daily["SPY"];
				if (!spy || spy.length < STOCK_MIN_BARS || !Object.keys(market).length) {
					const st2 = stockDataStatus();
					placeholders.push({
						id: s.id,
						status: "loading",
						statusText: st2.error ?? `Loading stock history from Twelve Data (${st2.loaded}/${st2.total} ready). The free plan allows 8 symbols a minute, so the first load takes about 12 minutes.`
					});
					continue;
				}
				if (!mkt.open) holds.groups[s.id] = `the US stock market is closed (${mkt.label})`;
				groups.push({
					id: s.id,
					label: s.label,
					kind: "stock",
					benchmark: s.benchmark,
					gauge: s.gauge ?? null,
					market,
					regimeD1: spy,
					sectorD1: daily[s.benchmark] ?? null,
					gaugeD1: s.gauge ? daily[s.gauge] ?? null : null,
					headlines: sectorHeadlines(st.external.marketHeadlines ?? [], s),
					fees: STOCK_FEES,
					rsRank,
					sectorRank: sectorRank[s.id] ?? 50,
					marketOpen: mkt.open,
					riskMult: s.riskMult ?? 1
				});
			}
		}
	}
	const stopped = [];
	for (const pos of Object.values(st.account.positions)) {
		let trade = null;
		if ((pos.asset ?? "crypto") === "crypto") {
			const bars = cryptoMarket[pos.sym]?.h4 ?? [];
			const from = pos.steppedTo ?? pos.entryTime;
			for (const bar of bars) {
				if (bar.time < from) continue;
				trade = stepPosition(st.account, pos.sym, bar, null);
				if (trade) break;
				pos.steppedTo = bar.time + TF["4H"].ms;
			}
			const px = live[pos.sym];
			if (!trade && px != null) trade = stepPosition(st.account, pos.sym, {
				time: now,
				open: px,
				high: px,
				low: px,
				close: px
			}, null);
		} else {
			const bars = stockDaily[pos.sym] ?? [];
			const atr = bars.length > 20 ? last(atrSeries(bars, 14)) : null;
			const entryDay = new Date(pos.entryTime).toISOString().slice(0, 10);
			for (const bar of bars) {
				if (bar.date <= (pos.steppedDate ?? entryDay)) continue;
				trade = stepPosition(st.account, pos.sym, bar, atr);
				if (trade) break;
				pos.steppedDate = bar.date;
			}
			const q = stockQuotes[pos.sym];
			if (!trade && q && mkt.open) {
				const bar = entryDay < mkt.todayET ? {
					time: now,
					open: q.open ?? q.price,
					high: Math.max(q.high ?? q.price, q.price),
					low: Math.min(q.low ?? q.price, q.price),
					close: q.price
				} : {
					time: now,
					open: q.price,
					high: q.price,
					low: q.price,
					close: q.price
				};
				trade = stepPosition(st.account, pos.sym, bar, atr);
			}
		}
		if (trade) stopped.push(trade);
	}
	if (!groups.length && placeholders.some((p) => p.status === "error")) throw new Error(placeholders.find((p) => p.status === "error").statusText);
	step("analyst", "Agents are reviewing every sector");
	const res = runDesk({
		now,
		account: st.account,
		groups,
		watch: st.watch,
		livePrices: live,
		holds,
		external: {
			fearGreed: st.external.fearGreed,
			coinbase: st.external.coinbase,
			liveSession: true,
			sessionLow: mkt.open ? Object.fromEntries(Object.entries(stockQuotes).filter(([, q]) => q?.low > 0).map(([s, q]) => [s, q.low])) : {},
			sessionOpen: mkt.open ? Object.fromEntries(Object.entries(stockQuotes).filter(([, q]) => q?.open > 0).map(([s, q]) => [s, q.open])) : {}
		},
		config: {
			...DESK_CONFIG,
			allowShorts: !!settings.shorts,
			execute: !!settings.auto,
			requireLivePrice: true
		}
	});
	const entries = [];
	const add = (kind, text) => entries.push({
		time: now,
		kind,
		text
	});
	const closedAll = [...stopped, ...res.closed];
	for (const t of closedAll) add(t.net > 0 ? "win" : "loss", `Closed ${t.dir > 0 ? "long" : "short"} ${t.sym} (${labelOf(t.sector ?? "crypto")}) — ${t.reason} — ${money$1(t.net)}${t.asset === "stock" ? "" : " after fees"}`);
	for (const p of res.opened) add("open", `Opened ${p.dir > 0 ? "long" : "short"} ${p.sym} (${labelOf(p.sector)}) with ${money$1(p.notional)} — stop ${p.stop.toPrecision(5)}`);
	for (const g of res.groups) {
		for (const [sym, w] of Object.entries(g.watch)) if (!st.watch?.[g.id]?.[sym]) add("watch", `Saved ${sym} (${g.label}) for later — waiting for ${w.trigger}`);
		const prev = st.last?.groups?.find((x) => x.id === g.id)?.brief;
		if (prev && g.brief && prev.allowLong !== g.brief.allowLong) add("brief", `${g.label}: buying ${g.brief.allowLong ? "now allowed" : "now blocked"}`);
	}
	st.watch = Object.fromEntries(res.groups.map((g) => [g.id, g.watch]));
	const byId = new Map(res.groups.map((g) => [g.id, g]));
	const phById = new Map(placeholders.map((p) => [p.id, p]));
	st.last = {
		time: now,
		notices,
		snapshots: Object.fromEntries(res.groups.flatMap((g) => Object.entries(g.reads).filter(([, r]) => r).map(([sym, r]) => {
			const d = r.d1;
			return [sym, {
				points: d.window.slice(-30).map(({ time, close }) => ({
					time,
					close
				})),
				time: d.bar.time,
				rsi: d.rsi,
				ema50: d.ema50,
				high: d.rangeHigh,
				stale: holds.syms[sym] ?? (g.kind === "crypto" ? holds.groups.crypto : null)
			}];
		}))),
		waiting: res.waiting,
		groups: SECTORS.map((s) => {
			const base = {
				id: s.id,
				label: s.label,
				kind: s.kind,
				benchmark: s.benchmark
			};
			if (sectorsOn[s.id] === false) return {
				...base,
				status: "disabled",
				statusText: "Switched off in Portfolio settings.",
				brief: null,
				scouts: [],
				analyses: []
			};
			const g = byId.get(s.id);
			if (g) return {
				...base,
				status: "ok",
				statusText: "",
				brief: g.brief,
				scouts: g.scouts,
				analyses: g.analyses,
				radar: g.radar
			};
			const p = phById.get(s.id);
			return {
				...base,
				status: p?.status ?? "loading",
				statusText: p?.statusText ?? "Waiting for data.",
				brief: null,
				scouts: [],
				analyses: []
			};
		})
	};
	st.log = [...entries, ...st.log].slice(0, LOG_MAX$1);
	st.review = reviewSignals(st.review, res.groups, live, now, holds);
	st.passed = notePassed(st.passed ?? [], res.groups, st.account, now);
	return {
		res,
		live,
		holds,
		notices,
		closed: closedAll,
		cryptoMarket,
		marketOpen: mkt.open
	};
}
function tradeAlerts(opened, closed) {
	return [...opened.map((p) => ({
		title: `Paper trade: BUY ${p.sym}`,
		message: `${labelOf(p.sector)} · ${money$1(p.notional)} at ${p.entry.toPrecision(6)} · stop ${p.stop.toPrecision(6)}`,
		event: "paperTrades",
		priority: 3,
		url: pageLink("#/paper"),
		sequenceId: `paper_${p.id}`
	})), ...closed.map((t) => ({
		title: `Paper trade closed: ${t.sym} ${t.net >= 0 ? "+" : "-"}$${Math.abs(t.net).toFixed(2)}`,
		message: `${labelOf(t.sector ?? "crypto")} · ${t.reason}`,
		event: "paperTrades",
		priority: 3,
		url: pageLink("#/paper")
	}))];
}
function signalAlerts(groups, now) {
	return groups.flatMap((g) => g.analyses.filter((a) => a.decision !== "REJECT").map((a) => ({
		key: `${a.sym}|${dayOf(now)}`,
		alert: {
			title: `Signal: ${a.decision} ${a.sym} (${g.label})`,
			message: a.note ? `${a.summary} ${a.note}` : a.summary,
			event: "signals",
			priority: 3,
			url: pageLink("#/desk")
		}
	})));
}
var reboundAlert = (r) => ({
	title: "Rebound watch · " + r.sym,
	message: "Price recovered from a 24-hour low. Watch only. No order placed.",
	event: "signals",
	sequenceId: "bounce-" + r.key,
	url: pageLink("#/desk")
});
async function findRebounds({ now, account, cryptoMarket, live, holds, history: known = [], cache = /* @__PURE__ */ new Map() }) {
	const candidates = Object.entries(cryptoMarket).filter(([sym, m]) => !holds.syms[sym] && !account.positions[sym] && needsBounceScan(m.d1));
	const boundary = Math.floor(now / FOUR) * FOUR;
	const missing = [];
	const pending = (known ?? []).filter((r) => !r.plan?.exit && r.market !== false && now - r.time < 6048e5 && !holds.syms[r.sym] && cryptoMarket[r.sym]);
	const wanted = /* @__PURE__ */ new Set([...candidates.map(([sym]) => sym), ...pending.map((r) => r.sym)]);
	if (wanted.size && cryptoMarket.BTC) wanted.add("BTC");
	const frames = {};
	await Promise.all([...wanted].map(async (sym) => {
		let bars = cryptoMarket[sym].h4 ?? cache.get(sym);
		if (bars?.at(-1)?.time !== boundary - 144e5) {
			bars = closedOnly(await load4h(sym) ?? [], FOUR, now);
			cache.set(sym, bars);
		}
		if (bars.at(-1)?.time !== boundary - 144e5) missing.push(sym);
		frames[sym] = bars;
	}));
	const signals = candidates.map(([sym, m]) => {
		const bars = frames[sym];
		const flag = rebound(m.d1, bars, now);
		if (!flag || live[sym] <= flag.low || Date.now() >= flag.expires) return null;
		return {
			...flag,
			sym,
			key: sym + "-" + flag.time,
			points: bars.slice(-24).map((b) => ({
				time: b.time + FOUR,
				close: b.close
			}))
		};
	});
	return (previous) => {
		const history = [...previous ?? []];
		const fresh = [];
		const active = [];
		const charts = {};
		for (const { points, ...signal } of signals.filter(Boolean)) {
			const i = history.findIndex((x) => x.key === signal.key);
			if (i < 0 && history.some((x) => x.sym === signal.sym && signal.time - x.time < 2592e5)) continue;
			if (i < 0) history.unshift(signal);
			else history[i] = {
				...history[i],
				...signal
			};
			active.push(signal.key);
			charts[signal.sym] = points;
			if (i < 0 && now - signal.time < 144e5) fresh.push(signal);
		}
		for (const [i, r] of history.entries()) {
			if (!frames[r.sym] || r.plan?.exit || now - r.time >= 6048e5) continue;
			const market = r.market ?? bitcoinBounce(frames.BTC ?? [], r.time);
			const plan = reversalPlan({
				...r,
				market
			}, frames[r.sym], now);
			history[i] = {
				...r,
				market,
				plan
			};
		}
		return {
			rebounds: history.slice(0, 100),
			active,
			missing,
			charts,
			fresh
		};
	};
}
// src/lib/notify.js
var STORAGE = "pp_notify_v1";
var NTFY = "https://ntfy.sh";
var TOPIC_RE = {
	alert: /^pp-a-[A-Za-z0-9]{22}$/,
	reply: /^pp-r-[A-Za-z0-9]{22}$/
};
var TITLE_MAX = 120;
var MESSAGE_MAX = 600;
var DEFAULT_TTL = 12e4;
var OPEN_WAIT_MS = 8e3;
var STALE_MS = 1e5;
var WATCHDOG_MS = 15e3;
var SEEN_MAX = 500;
var BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
var DEFAULTS = Object.freeze({
	prompted: false,
	browser: false,
	ntfy: Object.freeze({
		enabled: false,
		alertTopic: null,
		replyTopic: null
	}),
	events: Object.freeze({
		paperTrades: true,
		liveTrades: true,
		signals: false
	})
});
var hasWindow = typeof window !== "undefined";
var nowSec = () => Math.floor(Date.now() / 1e3);
function randomBase62(len) {
	let out = "";
	const buf = new Uint8Array(len * 2);
	while (out.length < len) {
		globalThis.crypto.getRandomValues(buf);
		for (let i = 0; i < buf.length && out.length < len; i++) if (buf[i] < 248) out += BASE62[buf[i] % 62];
	}
	return out;
}
function safeEqual(given, expected) {
	if (typeof given !== "string" || typeof expected !== "string") return false;
	let diff = given.length ^ expected.length;
	for (let i = 0; i < expected.length; i++) diff |= (given.charCodeAt(i) || 0) ^ expected.charCodeAt(i);
	return diff === 0;
}
function clip(text, max) {
	const s = String(text ?? "").trim();
	return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}
function scrub(text) {
	return String(text ?? "").replace(/-----BEGIN[\s\S]*?(-----END[^-]*-----|$)/g, "[hidden]").replace(/organizations\/[^\s/]+\/apiKeys\/\S+/g, "[hidden]").replace(/https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?\S*/gi, "[local address]");
}
function deskUrl() {
	return pageLink("#/desk");
}
function resolveAppUrl(s) {
	if (s.startsWith("#")) return pageLink(s);
	if (s.startsWith(`prometheaprograms://open/#/`)) return s;
	const u = new URL(s);
	return u.protocol === "https:" ? u.href : deskUrl();
}
function resolveUrl(url) {
	if (!url) return deskUrl();
	try {
		return resolveAppUrl(String(url));
	} catch {
		return deskUrl();
	}
}
function seqId(raw) {
	if (raw == null || raw === "") return null;
	return String(raw).replace(/[^-_A-Za-z0-9]/g, "_").slice(0, 64);
}
function clampPriority(p) {
	const n = Math.round(Number(p));
	return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3;
}
var cache = null;
var settingsListeners = /* @__PURE__ */ new Set();
function isObj(v) {
	return v != null && typeof v === "object" && !Array.isArray(v);
}
function deepMerge(base, patch) {
	if (!isObj(patch)) return base;
	const out = { ...base };
	for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
	return out;
}
function sanitize(raw) {
	const r = isObj(raw) ? raw : {};
	const n = isObj(r.ntfy) ? r.ntfy : {};
	const e = isObj(r.events) ? r.events : {};
	const bool = (v, d) => typeof v === "boolean" ? v : d;
	return {
		prompted: bool(r.prompted, DEFAULTS.prompted),
		browser: bool(r.browser, DEFAULTS.browser),
		ntfy: {
			enabled: bool(n.enabled, DEFAULTS.ntfy.enabled),
			alertTopic: typeof n.alertTopic === "string" && TOPIC_RE.alert.test(n.alertTopic) ? n.alertTopic : null,
			replyTopic: typeof n.replyTopic === "string" && TOPIC_RE.reply.test(n.replyTopic) ? n.replyTopic : null
		},
		events: {
			paperTrades: bool(e.paperTrades, DEFAULTS.events.paperTrades),
			liveTrades: bool(e.liveTrades, DEFAULTS.events.liveTrades),
			signals: bool(e.signals, DEFAULTS.events.signals)
		}
	};
}
function emitSettings() {
	const s = loadNotifySettings();
	for (const fn of [...settingsListeners]) try {
		fn(s);
	} catch {}
}
function loadNotifySettings() {
	if (cache) return cache;
	let raw;
	try {
		raw = JSON.parse(localStorage.getItem(STORAGE) ?? "null");
	} catch {
		raw = null;
	}
	cache = sanitize(deepMerge(DEFAULTS, raw));
	return cache;
}
function saveNotifySettings(patch) {
	cache = sanitize(deepMerge(loadNotifySettings(), patch));
	try {
		localStorage.setItem(STORAGE, JSON.stringify(cache));
	} catch {}
	emitSettings();
	syncStream();
	return cache;
}
if (hasWindow) try {
	window.addEventListener("storage", (e) => {
		if (e.key !== STORAGE) return;
		cache = null;
		emitSettings();
		syncStream();
	});
} catch {}
var lastError = null;
var errorListeners = /* @__PURE__ */ new Set();
function setLastError(message) {
	const next = message ? {
		message,
		at: Date.now()
	} : null;
	if (!next && !lastError) return;
	lastError = next;
	for (const fn of [...errorListeners]) try {
		fn(lastError);
	} catch {}
}
function browserPermission() {
	if (typeof Notification === "undefined") return "unsupported";
	const p = Notification.permission;
	return p === "granted" || p === "denied" ? p : "default";
}
function openLink(link) {
	try {
		window.focus();
	} catch {}
	try {
		const u = new URL(link);
		if (u.origin === location.origin && u.pathname === location.pathname) {
			if (u.hash !== location.hash) location.hash = u.hash;
		} else window.open(link, "_blank", "noopener");
	} catch {}
}
var shown = /* @__PURE__ */ new Map();
async function showBrowser(title, body, link, tag) {
	const opts = { body };
	if (tag) opts.tag = tag;
	try {
		const n = new Notification(title, opts);
		n.onclick = () => {
			openLink(link);
			try {
				n.close();
			} catch {}
		};
		if (tag) {
			shown.set(tag, n);
			n.onclose = () => {
				if (shown.get(tag) === n) shown.delete(tag);
			};
		}
		return { ok: true };
	} catch {
		try {
			const reg = await navigator.serviceWorker?.getRegistration?.();
			if (reg?.showNotification) {
				await reg.showNotification(title, {
					...opts,
					data: { url: link }
				});
				return { ok: true };
			}
		} catch {}
		return {
			ok: false,
			error: "This browser would not show the alert. Use the phone app instead."
		};
	}
}
function closeBrowser(tag) {
	const n = tag && shown.get(tag);
	if (n) {
		shown.delete(tag);
		try {
			n.close();
		} catch {}
	}
}
function describeNtfyError(status, data) {
	if (status === 429 || data && Math.floor(Number(data.code) / 100) === 429) return "ntfy.sh is limiting alerts from this connection for now (it allows about 250 a day). Try again later.";
	if (status === 413) return "The alert was too long for ntfy.sh.";
	if (status >= 500) return `ntfy.sh had a problem (error ${status}). Try again later.`;
	return `ntfy.sh did not accept the alert (error ${status}${data && typeof data.error === "string" ? `: ${data.error}` : ""}).`;
}
async function publish(payload) {
	try {
		const body = JSON.stringify(payload);
		const res = await nativeRequest(`${NTFY}/`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body
		});
		let data = null;
		try {
			data = JSON.parse(res.text);
		} catch {
			data = null;
		}
		if (!res.ok) return {
			ok: false,
			error: describeNtfyError(res.status, data),
			data
		};
		return {
			ok: true,
			data
		};
	} catch {
		return {
			ok: false,
			error: "Could not reach ntfy.sh. Check the internet connection."
		};
	}
}
function phoneTopic(s) {
	return s.ntfy.enabled && s.ntfy.alertTopic ? s.ntfy.alertTopic : null;
}
async function notify({ title, message, priority = 3, tags = [], url = null, event = "system", sequenceId = null, phone = true } = {}) {
	const result = {
		browser: false,
		phone: false,
		error: null
	};
	try {
		const s = loadNotifySettings();
		if (event !== "system" && s.events[event] === false) return result;
		const t = clip(scrub(title), TITLE_MAX) || "Promethea Programs";
		const m = clip(scrub(message), MESSAGE_MAX) || t;
		const link = resolveUrl(url);
		const seq = seqId(sequenceId);
		const errors = [];
		if (s.browser && browserPermission() === "granted") {
			const r = await showBrowser(t, m, link, sequenceId ?? void 0);
			result.browser = r.ok;
			if (!r.ok) errors.push(r.error);
		}
		const topic = phone ? phoneTopic(s) : null;
		if (topic && s.ntfy.replyTopic) {
			const payload = {
				topic,
				title: t,
				message: m,
				priority: clampPriority(priority),
				tags: Array.isArray(tags) ? tags.filter((x) => typeof x === "string" && x).slice(0, 5).map((x) => x.slice(0, 40)) : [],
				click: link,
				actions: [{
					action: "view",
					label: "Open app",
					url: link,
					clear: true
				}]
			};
			if (seq) payload.sequence_id = seq;
			const r = await publish(payload);
			result.phone = r.ok;
			if (r.ok) setLastError(null);
			else errors.push(r.error);
		}
		if (errors.length) {
			result.error = errors.join(" ");
			setLastError(result.error);
		}
	} catch {
		result.error = "Something went wrong while sending the alert.";
		setLastError(result.error);
	}
	return result;
}
var pending = /* @__PURE__ */ new Map();
var pendingListeners = /* @__PURE__ */ new Set();
var pendingSnapshot = [];
var seen = /* @__PURE__ */ new Set();
function emitPending() {
	pendingSnapshot = [...pending.values()].sort((a, b) => a.expiresAt - b.expiresAt).map(({ id, title, message, expiresAt }) => ({
		id,
		title,
		message,
		expiresAt
	}));
	for (const fn of [...pendingListeners]) try {
		fn(pendingSnapshot);
	} catch {}
}
function respondToConfirmation(id, decision) {
	const p = pending.get(String(id));
	if (!p || decision !== "confirm" && decision !== "reject") return false;
	if (Date.now() > p.expiresAt) {
		finish(p, "timeout", "clock");
		return false;
	}
	return finish(p, decision, "page");
}
function finalNote(p) {
	if (p.decision === "timeout") return "Trade request expired — not placed.";
	if (p.source === "page") return p.decision === "confirm" ? "Answered on the site: confirmed." : "Answered on the site: rejected — not placed.";
	return null;
}
function sendFinalUpdate(p) {
	const text = finalNote(p);
	const s = loadNotifySettings();
	if (!text || !p.alertTopic || !s.ntfy.enabled || s.ntfy.alertTopic !== p.alertTopic) return;
	publish({
		topic: p.alertTopic,
		title: p.title,
		message: text,
		priority: 2,
		click: p.link,
		sequence_id: p.seq
	}).then((r) => {
		if (!r.ok) setLastError(r.error);
	});
}
function finish(p, decision, source) {
	if (p.used) return false;
	p.used = true;
	p.decision = decision;
	p.source = source;
	clearTimeout(p.timer);
	pending.delete(p.id);
	closeBrowser(p.tag);
	emitPending();
	p.resolve(decision);
	if (p.published) sendFinalUpdate(p);
	syncStream();
	return true;
}
function sweepExpired() {
	const now = Date.now();
	for (const p of [...pending.values()]) if (now > p.expiresAt) finish(p, "timeout", "clock");
}
function remember(id) {
	seen.add(id);
	if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
}
function handleReply(msg, st) {
	if (!isObj(msg) || msg.event !== "message" || msg.topic !== st.topic || typeof msg.id !== "string" || !msg.id) return;
	if (seen.has(msg.id)) return;
	remember(msg.id);
	st.lastId = msg.id;
	let body;
	try {
		body = JSON.parse(msg.message);
	} catch {
		return;
	}
	if (!isObj(body) || body.v !== 1 || typeof body.t !== "string") return;
	const p = pending.get(body.t);
	if (!p || p.used || p.replyTopic !== msg.topic || p.t0 == null) return;
	if (typeof msg.time !== "number" || msg.time < p.t0 || msg.time > p.t0 + p.ttlSec) return;
	if (body.d !== "confirm" && body.d !== "reject") return;
	if (!safeEqual(body.n, p.nonces[body.d])) return;
	if (Date.now() > p.expiresAt) {
		finish(p, "timeout", "clock");
		return;
	}
	finish(p, body.d, "phone");
}
function askConfirm({ id, title, message, ttlMs = DEFAULT_TTL, url = null } = {}) {
	const tid = id != null && id !== "" ? String(id) : `c${randomBase62(12)}`;
	const existing = pending.get(tid);
	if (existing) return {
		promise: existing.promise,
		respond: (d) => respondToConfirmation(tid, d)
	};
	const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : DEFAULT_TTL;
	const s = loadNotifySettings();
	const usePhone = !!(phoneTopic(s) && s.ntfy.replyTopic);
	const p = {
		id: tid,
		title: clip(scrub(title), TITLE_MAX) || "Confirm trade",
		message: clip(scrub(message), MESSAGE_MAX),
		expiresAt: Date.now() + ttl,
		ttlSec: Math.ceil(ttl / 1e3),
		nonces: {
			confirm: randomBase62(22),
			reject: randomBase62(22)
		},
		alertTopic: usePhone ? s.ntfy.alertTopic : null,
		replyTopic: usePhone ? s.ntfy.replyTopic : null,
		link: resolveUrl(url),
		seq: seqId(`trd_${tid}`),
		tag: `trd_${tid}`,
		t0: null,
		used: false,
		published: false,
		timer: null
	};
	p.promise = new Promise((resolve) => {
		p.resolve = resolve;
	});
	pending.set(tid, p);
	p.timer = setTimeout(() => finish(p, "timeout", "clock"), ttl);
	emitPending();
	ensureVisibilityHook();
	if (s.browser && browserPermission() === "granted") showBrowser(p.title, p.message || "Open the site to confirm or reject.", p.link, p.tag).catch(() => {});
	if (usePhone) (async () => {
		await waitFor(syncStream(), OPEN_WAIT_MS);
		if (p.used) return;
		const tail = `Answer within ${Math.max(1, Math.round(ttl / 6e4))} min. No answer = no trade.`;
		const body = p.message ? `${clip(p.message, MESSAGE_MAX - tail.length - 2)}\n\n${tail}` : tail;
		const reply = `${NTFY}/${p.replyTopic}`;
		const answer = (d, n) => ({
			action: "http",
			label: d === "confirm" ? "Confirm" : "Reject",
			url: reply,
			method: "POST",
			headers: { Firebase: "no" },
			body: JSON.stringify({
				v: 1,
				t: tid,
				d,
				n
			}),
			clear: true
		});
		const sentAt = nowSec();
		const r = await publish({
			topic: p.alertTopic,
			title: p.title,
			message: body,
			priority: 5,
			tags: [],
			click: p.link,
			sequence_id: p.seq,
			actions: [
				answer("confirm", p.nonces.confirm),
				answer("reject", p.nonces.reject),
				{
					action: "view",
					label: "Open app",
					url: p.link,
					clear: true
				}
			]
		});
		if (!r.ok) {
			setLastError(r.error);
			return;
		}
		setLastError(null);
		p.t0 = Number.isFinite(r.data?.time) ? r.data.time : sentAt;
		p.published = true;
		if (p.used) sendFinalUpdate(p);
	})().catch(() => {});
	return {
		promise: p.promise,
		respond: (d) => respondToConfirmation(tid, d)
	};
}
function waitFor(promise, ms) {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(false), ms);
		Promise.resolve(promise).then((v) => {
			clearTimeout(timer);
			resolve(v);
		}, () => {
			clearTimeout(timer);
			resolve(false);
		});
	});
}
var stream = null;
function wantedTopic() {
	const s = loadNotifySettings();
	const topic = s.ntfy.enabled ? s.ntfy.replyTopic : null;
	if (!topic) return null;
	for (const p of pending.values()) if (p.replyTopic === topic && !p.used) return topic;
	return null;
}
function syncStream() {
	const topic = wantedTopic();
	if (!topic) {
		stopStream();
		return Promise.resolve(false);
	}
	if (stream && stream.topic === topic) return stream.openPromise;
	stopStream();
	return startStream(topic).openPromise;
}
function startStream(topic) {
	const st = {
		topic,
		es: null,
		lastId: null,
		since0: nowSec() - 60,
		lastActivity: Date.now(),
		attempts: 0,
		watchdog: null,
		retryTimer: null,
		resolveOpen: null
	};
	st.openPromise = new Promise((resolve) => {
		st.resolveOpen = resolve;
	});
	stream = st;
	connect(st, null);
	st.watchdog = setInterval(() => {
		if (stream === st && Date.now() - st.lastActivity > STALE_MS) reconnect(st);
	}, WATCHDOG_MS);
	return st;
}
function stopStream() {
	const st = stream;
	if (!st) return;
	stream = null;
	clearInterval(st.watchdog);
	clearTimeout(st.retryTimer);
	try {
		st.es?.close();
	} catch {}
	st.es = null;
	st.resolveOpen(false);
}
function connect(st, since) {
	if (typeof EventSource === "undefined") {
		st.resolveOpen(false);
		return;
	}
	const url = `${NTFY}/${st.topic}/sse${since ? `?since=${encodeURIComponent(since)}` : ""}`;
	let es;
	try {
		es = new EventSource(url);
	} catch {
		scheduleReconnect(st);
		return;
	}
	st.es = es;
	st.lastActivity = Date.now();
	const live = () => stream === st && st.es === es;
	es.addEventListener("open", () => {
		if (!live()) return;
		st.attempts = 0;
		st.lastActivity = Date.now();
		st.resolveOpen(true);
	});
	es.addEventListener("keepalive", () => {
		if (live()) st.lastActivity = Date.now();
	});
	es.onmessage = (e) => {
		if (!live()) return;
		st.lastActivity = Date.now();
		let msg;
		try {
			msg = JSON.parse(e.data);
		} catch {
			return;
		}
		handleReply(msg, st);
	};
	es.onerror = () => {
		if (live()) scheduleReconnect(st);
	};
}
function resumeFrom(st) {
	return st.lastId ?? String(st.since0);
}
function scheduleReconnect(st) {
	if (stream !== st || st.retryTimer) return;
	try {
		st.es?.close();
	} catch {}
	st.es = null;
	const delay = Math.min(3e4, 1e3 * 2 ** st.attempts);
	st.attempts += 1;
	st.retryTimer = setTimeout(() => {
		st.retryTimer = null;
		if (stream === st) connect(st, resumeFrom(st));
	}, delay);
}
function reconnect(st) {
	if (stream !== st) return;
	clearTimeout(st.retryTimer);
	st.retryTimer = null;
	try {
		st.es?.close();
	} catch {}
	st.es = null;
	connect(st, resumeFrom(st));
}
async function pollOnce() {
	const st = stream;
	if (!st) return;
	try {
		const res = await fetch(`${NTFY}/${st.topic}/json?poll=1&since=${encodeURIComponent(resumeFrom(st))}`);
		if (!res.ok) return;
		const text = await res.text();
		for (const line of text.split("\n")) {
			if (!line.trim() || stream !== st) continue;
			let msg;
			try {
				msg = JSON.parse(line);
			} catch {
				continue;
			}
			handleReply(msg, st);
		}
	} catch {}
}
var visibilityHooked = false;
function ensureVisibilityHook() {
	if (visibilityHooked || typeof document === "undefined") return;
	visibilityHooked = true;
	try {
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState !== "visible") return;
			sweepExpired();
			const st = stream;
			if (!st) return;
			if (!st.es || st.es.readyState === 2 || Date.now() - st.lastActivity > STALE_MS) reconnect(st);
			pollOnce();
		});
	} catch {}
}
// src/desk/live/liveStore.js
var LIVE_STORAGE_KEY = "pp_live_auto_v1";
var LIVE_MODES = [
	"off",
	"auto",
	"confirm"
];
var LOG_MAX = 200;
var HANDLED_MAX = 200;
var DAYS_MAX = 40;
var defaults = () => ({
	version: 1,
	mode: "off",
	enabledAt: null,
	enabledBy: null,
	positions: {},
	days: {},
	consecutiveFailures: 0,
	log: [],
	lastCycle: null,
	account: null,
	handled: {}
});
var memory = null;
var listeners = /* @__PURE__ */ new Set();
function normalize(raw) {
	const base = defaults();
	if (!raw || typeof raw !== "object") return base;
	const s = {
		...base,
		...raw
	};
	if (!LIVE_MODES.includes(s.mode)) s.mode = "off";
	for (const k of [
		"positions",
		"days",
		"handled"
	]) if (!s[k] || typeof s[k] !== "object" || Array.isArray(s[k])) s[k] = {};
	if (!Array.isArray(s.log)) s.log = [];
	s.consecutiveFailures = Number(s.consecutiveFailures) || 0;
	return s;
}
function readRaw() {
	try {
		if (typeof localStorage !== "undefined") {
			const text = localStorage.getItem(LIVE_STORAGE_KEY);
			if (text != null) return JSON.parse(text);
			return memory;
		}
	} catch {}
	return memory;
}
function writeRaw(s) {
	memory = s;
	try {
		if (typeof localStorage !== "undefined") localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(s));
	} catch {}
}
function emit(s) {
	for (const fn of [...listeners]) try {
		fn(s);
	} catch {}
}
function trim(s) {
	if (s.log.length > LOG_MAX) s.log = s.log.slice(0, LOG_MAX);
	const handled = Object.entries(s.handled);
	if (handled.length > HANDLED_MAX) s.handled = Object.fromEntries(handled.sort((a, b) => b[1] - a[1]).slice(0, HANDLED_MAX));
	const days = Object.keys(s.days).sort();
	if (days.length > DAYS_MAX) for (const k of days.slice(0, days.length - DAYS_MAX)) delete s.days[k];
	return s;
}
function loadLive() {
	return normalize(structuredClone(readRaw()));
}
function saveLive(patchOrUpdater) {
	const cur = loadLive();
	let next;
	if (typeof patchOrUpdater === "function") {
		const out = patchOrUpdater(cur);
		next = out && typeof out === "object" ? out : cur;
	} else next = {
		...cur,
		...patchOrUpdater ?? {}
	};
	next = trim(normalize(next));
	writeRaw(next);
	emit(next);
	return next;
}
function pingLive() {
	emit(loadLive());
}
function logEntry(kind, text) {
	return {
		time: Date.now(),
		kind,
		text: String(text)
	};
}
function addLiveLog(kind, text) {
	return saveLive((s) => {
		s.log = [logEntry(kind, text), ...s.log];
	});
}
var MODE_TEXT = {
	off: "Automatic trading switched off",
	auto: "Auto Trade switched on — trades are placed without asking",
	confirm: "Auto Trade W/Confirmations switched on — every trade waits for your Confirm"
};
function setMode(mode, by = null) {
	if (!LIVE_MODES.includes(mode)) throw new Error(`Unknown live trading mode: ${mode}`);
	return saveLive((s) => {
		if (s.mode === mode) return;
		s.mode = mode;
		if (mode !== "off") {
			s.enabledAt = Date.now();
			s.enabledBy = by ?? null;
			s.consecutiveFailures = 0;
		}
		s.log = [logEntry("info", `${MODE_TEXT[mode]}${by ? ` (by ${by})` : ""}.`), ...s.log];
	});
}
function liveEvents(account, live, now = Date.now()) {
	const opened = Object.values(account?.positions ?? {}).filter((p) => !live.handled[String(p.id)] && !live.positions[p.sym] && now - p.entryTime < 6e5 && p.entryTime >= (live.enabledAt ?? 0));
	const closed = [];
	for (const pos of Object.values(live.positions ?? {})) {
		if (pos.status === "closing" || pos.closeWhenFilled) continue;
		const t = (account?.trades ?? []).find((x) => x.sym === pos.sym && (pos.paperId ? x.id === pos.paperId : x.exitTime > pos.entryTime));
		if (t && t.reason !== "Closed by hand") closed.push(t);
	}
	return {
		opened,
		closed
	};
}
// src/desk/live/liveTrader.js
var LIVE_RULES = {
	...LIMITS,
	dailyLossPct: 2,
	maxFailures: 3
};
var latestPaper = {};
var WATCHING = "every 5 minutes";
var CONFIRM_TTL = 12e4;
var MAX_ENTRY_DRIFT = .01;
var PENDING_GIVE_UP_MS = 6e5;
var chain = Promise.resolve();
var latestPrices = {};
var latestMarketOpen = false;
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var dayKey = (t) => new Date(t).toISOString().slice(0, 10);
var siteUrl = (hash) => pageLink(hash);
var money = (v) => `$${Number(v).toFixed(2)}`;
var px = (v) => v >= 100 ? v.toFixed(2) : v >= 1 ? v.toFixed(3) : v.toPrecision(4);
var qt = (q) => String(Number(Number(q).toFixed(q >= 1 ? 4 : 6)));
function serial(fn) {
	const p = chain.then(fn, fn);
	chain = p.catch(() => {});
	return p;
}
function decimals(inc) {
	const s = String(inc ?? "");
	const i = s.indexOf(".");
	return i < 0 ? 0 : s.replace(/0+$/, "").length - i - 1;
}
function floorTo(x, inc) {
	const f = 10 ** decimals(inc || "0.00000001");
	return Math.floor(x * f + 1e-9) / f;
}
function client() {
	const keys = loadKeys();
	return createCoinbaseClient(keys.apiKey, keys.apiSecret, PROXY_URL);
}
async function blocker() {
	const keys = loadKeys();
	if (!keys?.apiKey || !keys?.apiSecret) return "No Coinbase API key is saved on the server.";
	if (!signedRequestsReady()) return "The local proxy is switched off on the Live page.";
	try {
		await checkProxy(PROXY_URL);
	} catch (e) {
		return describeCoinbaseError(e).summary;
	}
	return null;
}
async function readAccount(c) {
	const acc = await c.getAllAccounts();
	let cash = 0;
	const crypto = {};
	for (const a of acc.accounts ?? []) {
		const v = Number(a.available_balance?.value ?? 0);
		if (!(v > 0)) continue;
		if (a.currency === "USD" || a.currency === "USDC") cash += v;
		else crypto[a.currency] = (crypto[a.currency] ?? 0) + v;
	}
	let equity = null;
	const equities = {};
	try {
		const list = (await c.listPortfolios())?.portfolios ?? [];
		const def = list.find((p) => p.type === "DEFAULT") ?? list[0];
		if (def?.uuid) {
			const b = await c.getPortfolioBreakdown(def.uuid);
			const bd = b?.breakdown ?? b ?? {};
			const total = Number(bd.portfolio_balances?.total_balance?.value);
			if (Number.isFinite(total) && total > 0 && (bd.portfolio_balances.total_balance.currency ?? "USD") === "USD") equity = total;
			const seen = /* @__PURE__ */ new Set();
			for (const p of bd.equity_positions ?? []) {
				if (!p?.asset || seen.has(p.account_uuid)) continue;
				seen.add(p.account_uuid);
				equities[p.asset] = Number(p.available_to_trade_equity ?? p.total_balance_equity ?? 0);
			}
		}
	} catch {}
	const verified = equity != null;
	if (equity == null) {
		equity = cash;
		for (const [sym, qty] of Object.entries(crypto)) if (latestPrices[sym]) equity += qty * latestPrices[sym];
	}
	return {
		equity,
		cash,
		crypto,
		equities,
		verified
	};
}
async function checkProduct(c, sym, asset) {
	const productId = `${sym}-USD`;
	const p = await c.getProduct(productId);
	if (asset === "stock" && p?.product_type !== "EQUITY") throw new Error(`${productId} on Coinbase is not a stock (it is ${p?.product_type ?? "unknown"}) — skipped`);
	if (asset === "crypto" && p?.product_type && p.product_type !== "SPOT") throw new Error(`${productId} is not a spot crypto product — skipped`);
	if (p?.trading_disabled || p?.status && !["online", "ONLINE"].includes(p.status) && asset === "crypto") throw new Error(`${productId} is not tradable right now`);
	return {
		productId,
		quoteMin: Math.max(asset === "stock" ? 1 : 0, Number(p?.quote_min_size) || 1),
		baseInc: p?.base_increment || (asset === "stock" ? "0.00001" : "0.00000001"),
		priceInc: p?.price_increment || p?.quote_increment || "0.01"
	};
}
var OrderEnded = class extends Error {};
var ENDED = [
	"CANCELLED",
	"EXPIRED",
	"FAILED"
];
var endedText = (o) => `order ${String(o.status).toLowerCase()}${o.reject_message ? `: ${o.reject_message}` : ""}`;
async function waitFill(c, orderId) {
	for (let i = 0; i < 10; i++) {
		const o = (await c.getOrder(orderId))?.order;
		if (o?.status === "FILLED") return o;
		if (ENDED.includes(o?.status)) throw new OrderEnded(endedText(o));
		await sleep(1e3);
	}
	return null;
}
function provesNotPlaced(e) {
	if (e instanceof OrderEnded) return true;
	if (!(e instanceof CoinbaseError)) return false;
	if ([
		"order_rejected",
		"auth",
		"key_invalid",
		"proxy_off",
		"proxy_forbidden_origin",
		"proxy_wrong_service",
		"proxy_outdated"
	].includes(e.kind)) return true;
	return e.kind === "http" && e.status >= 400 && e.status < 500;
}
function failure(text) {
	const s = saveLive((x) => {
		x.consecutiveFailures = (x.consecutiveFailures ?? 0) + 1;
	});
	addLiveLog("error", text);
	notify({
		title: "Live trade problem",
		message: text,
		event: "liveTrades",
		priority: 4,
		url: siteUrl("#/live")
	});
	if (s.consecutiveFailures >= LIVE_RULES.maxFailures && s.mode !== "off") {
		setMode("off", "safety stop");
		addLiveLog("error", `Auto Trade paused after ${LIVE_RULES.maxFailures} failed orders in a row. Last problem: ${text}`);
		notify({
			title: "Auto Trade paused",
			message: `Paused after ${LIVE_RULES.maxFailures} failed orders in a row: ${text}`,
			event: "liveTrades",
			priority: 5,
			url: siteUrl("#/live")
		});
	}
}
async function placeEntry(c, plan) {
	const { sym, asset, sector, sectorLabel, stop, sizeUsd, clientOrderId } = plan;
	let prod;
	try {
		prod = await checkProduct(c, sym, asset);
	} catch (e) {
		addLiveLog("info", `Skipped ${sym}: ${e.message}`);
		return;
	}
	if (loadLive().mode === "off" || loadLive().positions[sym]) return;
	saveLive((s) => {
		s.positions[sym] = {
			sym,
			paperId: plan.paperId,
			asset,
			sector,
			sectorLabel: sectorLabel ?? null,
			productId: prod.productId,
			qty: 0,
			entryPrice: plan.price,
			entryTime: Date.now(),
			stop,
			initialStop: stop,
			exitLevel: plan.exitLevel ?? null,
			stopOrderId: null,
			clientOrderId,
			orderId: null,
			status: "pending",
			cost: 0
		};
	});
	let orderId = null;
	try {
		const size = sizeUsd.toFixed(2);
		const res = asset === "stock" ? await c.placeEquityMarketBuy(clientOrderId, prod.productId, size) : await c.placeMarketBuy(clientOrderId, prod.productId, size);
		orderId = res?.success_response?.order_id ?? res?.order_id ?? null;
		if (!orderId) throw new Error("Coinbase did not return an order id");
		saveLive((s) => {
			if (s.positions[sym]) s.positions[sym].orderId = orderId;
		});
		const fill = await waitFill(c, orderId);
		if (!fill) {
			addLiveLog("buy", `Buy order for ${sym} sent (${money(sizeUsd)}); waiting for Coinbase to report the fill.`);
			return;
		}
		await markFilled(c, sym, fill, prod);
	} catch (e) {
		if (provesNotPlaced(e)) {
			saveLive((s) => {
				delete s.positions[sym];
			});
			failure(`Could not buy ${sym}: ${e instanceof OrderEnded ? e.message : describeCoinbaseError(e).summary}`);
			return;
		}
		const why = describeCoinbaseError(e).summary;
		addLiveLog("error", `${sym}: the connection dropped while ${orderId ? "waiting for the buy to fill" : "sending the buy order"} (${why}). Coinbase may have taken it — the bot will look the order up and finish setting it up.`);
		notify({
			title: `Checking a live order: ${sym}`,
			message: "The connection dropped while placing a buy. The bot will look it up on Coinbase and set its stop when it finds it.",
			event: "liveTrades",
			priority: 4,
			url: siteUrl("#/live")
		});
	}
}
async function markFilled(c, sym, fill, prod) {
	const qty = Number(fill.filled_size);
	const avg = Number(fill.average_filled_price);
	const pos = saveLive((x) => {
		x.consecutiveFailures = 0;
		const p = x.positions[sym];
		if (p) Object.assign(p, {
			qty,
			entryPrice: avg,
			cost: Number(fill.filled_value ?? qty * avg) + Number(fill.total_fees ?? 0),
			status: "open",
			orderId: fill.order_id ?? p.orderId
		});
	}).positions[sym];
	if (!pos) return;
	addLiveLog("buy", `Bought ${qt(qty)} ${sym} at $${px(avg)} (${money(qty * avg)}), stop $${px(pos.stop)}.`);
	notify({
		title: `Live trade placed: BUY ${qt(qty)} ${sym} @ $${px(avg)}`,
		message: `${pos.sectorLabel ?? pos.sector} · ${money(qty * avg)} · stop $${px(pos.stop)}`,
		event: "liveTrades",
		priority: 4,
		url: siteUrl("#/live"),
		sequenceId: `trd_${pos.clientOrderId}`
	});
	if (pos.closeWhenFilled) {
		await exitPosition(c, sym, pos.closeWhenFilled);
		return;
	}
	if (pos.asset === "crypto") await protect(c, sym, prod);
	else addLiveLog("info", `${sym}: Coinbase has no stop orders for stocks — the bot will sell if it trades at or below $${px(pos.stop)} during market hours.`);
}
async function reconcilePending(c, pos) {
	try {
		let order = null;
		if (pos.orderId) order = (await c.getOrder(pos.orderId))?.order ?? null;
		else {
			const find = (list) => (list?.orders ?? []).find((o) => o.client_order_id === pos.clientOrderId) ?? null;
			order = find(await c.listOrders({ limit: 100 }));
			if (!order) try {
				order = find(await c.listOrders({
					limit: 100,
					product_ids: pos.productId
				}));
			} catch {}
			if (!order) {
				if (Date.now() - (pos.entryTime ?? 0) > PENDING_GIVE_UP_MS) {
					saveLive((s) => {
						delete s.positions[pos.sym];
					});
					addLiveLog("error", `${pos.sym}: no buy order with id ${pos.clientOrderId} was found on Coinbase after ${PENDING_GIVE_UP_MS / 6e4} minutes, so it was most likely never placed. Check your Coinbase orders to be sure.`);
					notify({
						title: `Check Coinbase: ${pos.sym}`,
						message: `A buy whose connection dropped could not be found on Coinbase. It was most likely never placed — please check your Coinbase orders.`,
						event: "liveTrades",
						priority: 5,
						url: siteUrl("#/live")
					});
				}
				return;
			}
			saveLive((s) => {
				if (s.positions[pos.sym]) s.positions[pos.sym].orderId = order.order_id ?? null;
			});
		}
		if (order?.status === "FILLED") await markFilled(c, pos.sym, order, await checkProduct(c, pos.sym, pos.asset));
		else if (ENDED.includes(order?.status)) {
			saveLive((s) => {
				delete s.positions[pos.sym];
			});
			addLiveLog("error", `Buy of ${pos.sym} did not complete: ${endedText(order)}.`);
		}
	} catch {}
}
async function protect(c, sym, prod) {
	const pos = loadLive().positions[sym];
	if (!pos || !(pos.qty > 0)) return;
	const qty = floorTo(pos.qty, prod.baseInc);
	const limit = floorTo(pos.stop * .985, prod.priceInc);
	const stopPrice = floorTo(pos.stop, prod.priceInc);
	try {
		const res = await c.placeStopLimitSell(`${pos.clientOrderId}-stop-${Date.now().toString(36)}`, prod.productId, String(qty), String(stopPrice), String(limit));
		const id = res?.success_response?.order_id ?? res?.order_id;
		saveLive((s) => {
			if (s.positions[sym]) s.positions[sym].stopOrderId = id ?? null;
		});
		addLiveLog("info", `Stop-loss order placed on Coinbase for ${sym} at $${px(stopPrice)}.`);
	} catch (e) {
		addLiveLog("error", `${sym} has NO stop-loss order on Coinbase (${describeCoinbaseError(e).summary}). The bot will watch it ${WATCHING}.`);
		notify({
			title: `${sym} is not protected by a stop order`,
			message: `Placing the stop-loss on Coinbase failed. The bot watches it ${WATCHING}.`,
			event: "liveTrades",
			priority: 5,
			url: siteUrl("#/live")
		});
	}
}
async function exitPosition(c, sym, reason) {
	const pos = loadLive().positions[sym];
	if (!pos) return;
	if (pos.status === "pending") {
		saveLive((s) => {
			if (s.positions[sym]) s.positions[sym].closeWhenFilled = reason;
		});
		addLiveLog("info", `${sym}: ${reason} — its buy is still being confirmed, so it will be sold as soon as Coinbase reports the fill.`);
		return;
	}
	saveLive((s) => {
		if (s.positions[sym]) s.positions[sym].status = "closing";
	});
	if (pos.asset === "stock" && !latestMarketOpen) {
		addLiveLog("info", `${sym}: ${reason} — the stock market is closed, so it will be sold at the next regular session.`);
		return;
	}
	try {
		if (pos.stopOrderId) try {
			await c.cancelOrders([pos.stopOrderId]);
		} catch {}
		const prod = await checkProduct(c, sym, pos.asset);
		const sent = pos.exitId ? (await c.listOrders({
			limit: 100,
			product_ids: prod.productId
		}))?.orders?.find((o) => o.client_order_id === pos.exitId && !ENDED.includes(o.status)) : null;
		const acct = await readAccount(c);
		if (pos.asset === "stock" && !acct.verified) throw new Error("Stock holdings unavailable. Retrying exit next cycle.");
		const held = pos.asset === "stock" ? acct.equities[sym] ?? 0 : acct.crypto[sym] ?? 0;
		const qty = sent ? Number(sent.filled_size) || pos.qty : floorTo(Math.min(pos.qty || held, held), prod.baseInc);
		if (!(qty > 0)) {
			saveLive((s) => {
				delete s.positions[sym];
			});
			addLiveLog("info", `${sym}: nothing left to sell on Coinbase (it may already have been sold by its stop order).`);
			return;
		}
		const id = `${pos.clientOrderId}-exit-${Date.now().toString(36)}`;
		if (!sent) saveLive((s) => {
			if (s.positions[sym]) s.positions[sym].exitId = id;
		});
		const res = sent ?? (pos.asset === "stock" ? await c.placeEquityMarketSell(id, prod.productId, String(qty)) : await c.placeMarketSell(id, prod.productId, String(qty)));
		const orderId = res?.success_response?.order_id ?? res?.order_id;
		const fill = orderId ? await waitFill(c, orderId) : null;
		const avg = Number(fill?.average_filled_price) || latestPrices[sym] || pos.entryPrice;
		const pnl = qty * avg - Number(fill?.total_fees ?? 0) - (pos.cost || pos.qty * pos.entryPrice) * (qty / (pos.qty || qty));
		saveLive((s) => {
			delete s.positions[sym];
			s.consecutiveFailures = 0;
			const d = s.days[dayKey(Date.now())] ??= {
				startEquity: acct.equity,
				realized: 0
			};
			d.realized = (d.realized ?? 0) + pnl;
		});
		addLiveLog("sell", `Sold ${qt(qty)} ${sym} at $${px(avg)} — ${reason} — ${pnl >= 0 ? "+" : "-"}${money(Math.abs(pnl))}.`);
		notify({
			title: `Live trade closed: SELL ${sym} ${pnl >= 0 ? "+" : "-"}${money(Math.abs(pnl))}`,
			message: `${reason} · ${qt(qty)} at $${px(avg)}`,
			event: "liveTrades",
			priority: 4,
			url: siteUrl("#/live")
		});
	} catch (e) {
		failure(`Could not sell ${sym}: ${describeCoinbaseError(e).summary}`);
	}
}
function runLiveCycle({ now = Date.now(), account = {
	positions: {},
	trades: []
}, prices = {}, stockMarketOpen = false, buy = true } = {}) {
	const paperPositions = account.positions;
	latestPrices = { ...prices };
	latestPaper = paperPositions;
	latestMarketOpen = !!stockMarketOpen;
	if (loadLive().mode === "off") return Promise.resolve();
	return serial(async () => {
		pingLive();
		let text = "Checked — nothing to do.";
		let ok = true;
		try {
			if (loadLive().mode === "off") return;
			const why = await blocker();
			if (why) {
				ok = false;
				text = why;
				return;
			}
			const c = client();
			const acct = await readAccount(c);
			const day = dayKey(now);
			saveLive((s) => {
				s.account = {
					equity: acct.equity,
					cash: acct.cash,
					time: now
				};
				if (acct.verified) s.days[day] ??= {
					startEquity: acct.equity,
					realized: 0
				};
			});
			const today = loadLive().days[day];
			const downPct = acct.verified && today?.startEquity > 0 ? (acct.equity - today.startEquity) / today.startEquity * 100 : 0;
			const halted = !acct.verified || today?.halted || downPct <= -LIVE_RULES.dailyLossPct;
			if (acct.verified && halted && !today.halted) {
				saveLive((s) => {
					s.days[day].halted = true;
				});
				addLiveLog("info", `Down ${downPct.toFixed(1)}% today — no new live buys until tomorrow (UTC).`);
				notify({
					title: "Live trading: daily loss limit reached",
					message: `Down ${downPct.toFixed(1)}% today. No new buys until tomorrow; exits still run.`,
					event: "liveTrades",
					priority: 4,
					url: siteUrl("#/live")
				});
			}
			for (const t of liveEvents(account, loadLive(), now).closed) await exitPosition(c, t.sym, `the desk closed it (${t.reason})`);
			for (const pos of Object.values(loadLive().positions)) {
				const price = latestPrices[pos.sym];
				if (pos.status === "pending") {
					await reconcilePending(c, pos);
					continue;
				}
				if (pos.status === "closing") {
					await exitPosition(c, pos.sym, "finishing an earlier sell");
					continue;
				}
				if (pos.asset === "crypto" && pos.stopOrderId) try {
					const o = (await c.getOrder(pos.stopOrderId))?.order;
					if (o?.status === "FILLED") {
						const avg = Number(o.average_filled_price);
						const pnl = Number(o.filled_size) * avg - Number(o.total_fees ?? 0) - (pos.cost || pos.qty * pos.entryPrice);
						saveLive((s) => {
							delete s.positions[pos.sym];
							const d = s.days[day] ??= {
								startEquity: acct.equity,
								realized: 0
							};
							d.realized = (d.realized ?? 0) + pnl;
						});
						addLiveLog("sell", `${pos.sym} stop-loss order filled at $${px(avg)} — ${pnl >= 0 ? "+" : "-"}${money(Math.abs(pnl))}.`);
						notify({
							title: `Stop-loss filled: ${pos.sym}`,
							message: `Sold at $${px(avg)} (${pnl >= 0 ? "+" : "-"}${money(Math.abs(pnl))})`,
							event: "liveTrades",
							priority: 4,
							url: siteUrl("#/live")
						});
						continue;
					}
				} catch {}
				if ((pos.asset === "stock" ? latestMarketOpen : !pos.stopOrderId) && price != null && price <= pos.stop) {
					await exitPosition(c, pos.sym, `stop hit at $${px(price)}`);
					continue;
				}
				const paper = paperPositions[pos.sym];
				if (paper && paper.stop > pos.stop * 1.005) {
					saveLive((s) => {
						if (s.positions[pos.sym]) s.positions[pos.sym].stop = paper.stop;
					});
					addLiveLog("info", `${pos.sym}: stop raised to $${px(paper.stop)} to follow the desk.`);
					if (pos.asset === "crypto" && pos.stopOrderId) {
						try {
							await c.cancelOrders([pos.stopOrderId]);
						} catch {}
						saveLive((s) => {
							if (s.positions[pos.sym]) s.positions[pos.sym].stopOrderId = null;
						});
						try {
							await protect(c, pos.sym, await checkProduct(c, pos.sym, "crypto"));
						} catch {}
					}
				}
			}
			if (!halted && buy) for (const p of liveEvents(account, loadLive(), now).opened) {
				const done = () => saveLive((s) => {
					s.handled[String(p.id)] = now;
				});
				if (loadLive().mode === "off") break;
				const plan = sizeEntry(p, await readAccount(c));
				if (plan.skip) {
					if (!plan.retry) done();
					addLiveLog("info", `Skipped ${p.sym}: ${plan.skip}`);
					continue;
				}
				if (loadLive().mode === "confirm" && !p.meta?.authorized) {
					done();
					requestConfirm(plan, p);
					continue;
				}
				const claim = await claimTrade(p.id);
				if (claim === "unknown") {
					addLiveLog("info", `${p.sym}: could not check whether another device is placing this trade, so nothing was bought. Trying again on the next check.`);
					continue;
				}
				done();
				if (claim === "taken") {
					addLiveLog("info", `${p.sym}: your other device is placing this trade — not bought again here.`);
					continue;
				}
				await placeEntry(c, plan);
			}
			const s = loadLive();
			const n = Object.keys(s.positions).length;
			text = !acct.verified ? "Portfolio value unavailable. New buys blocked." : halted ? "Daily loss limit active. New buys blocked." : `Checked ${n} live position${n === 1 ? "" : "s"}; Coinbase balance ${money(acct.equity)} (cash ${money(acct.cash)}).`;
		} catch (e) {
			ok = false;
			text = `Live cycle failed: ${describeCoinbaseError(e).summary}`;
		} finally {
			saveLive({ lastCycle: {
				time: now,
				ok,
				text
			} });
		}
	});
}
function sizeEntry(p, acct) {
	const s = loadLive();
	const day = dayKey(Date.now());
	const today = s.days[day];
	if (p.meta?.extra || p.meta?.setup === "EMA recovery") return { skip: "research signal only" };
	if (s.mode === "off" || latestPaper[p.sym]?.id !== p.id || p.dir !== 1) return { skip: "no active long paper signal" };
	if (!acct.verified || !(today?.startEquity > 0)) return { skip: "portfolio value unavailable" };
	if (today.halted || acct.equity <= today.startEquity * (1 - LIVE_RULES.dailyLossPct / 100)) {
		saveLive((state) => {
			state.days[day].halted = true;
		});
		return { skip: "daily loss limit" };
	}
	const open = Object.values(s.positions);
	if (s.positions[p.sym]) return { skip: "already held live" };
	const asset = p.asset ?? "crypto";
	if (asset === "stock" && !latestMarketOpen) return { skip: "the stock market is closed" };
	const price = latestPrices[p.sym];
	if (!(price > 0)) return {
		skip: "no current price — trying again on the next check",
		retry: true
	};
	if (price > p.entry * 1.01) return { skip: `price ${px(price)} is more than ${(MAX_ENTRY_DRIFT * 100).toFixed(0)}% above the desk's entry ${px(p.entry)} — not chasing` };
	const stopPct = (price - p.stop) / price;
	if (!(stopPct > 0)) return { skip: "price is already at or below the stop" };
	if (open.some((x) => x.status === "pending")) return {
		skip: "an earlier buy is still being confirmed — trying again on the next check",
		retry: true
	};
	const sizeUsd = liveBudget(acct, open, p, price);
	if (sizeUsd < 1) return { skip: "not enough cash on Coinbase" };
	return {
		sym: p.sym,
		paperId: p.id,
		asset,
		sector: p.sector ?? "crypto",
		sectorLabel: p.meta?.sectorLabel,
		price,
		stop: p.stop,
		stopPct,
		exitLevel: p.meta?.exitLevel ?? null,
		sizeUsd,
		clientOrderId: `pp-${String(p.id).replace(/[^A-Za-z0-9]/g, "").slice(-24)}`
	};
}
function requestConfirm(plan, paper) {
	const { promise } = askConfirm({
		id: plan.clientOrderId,
		title: `Confirm trade? BUY ${plan.sym} ~${money(plan.sizeUsd)}`,
		message: `${plan.sectorLabel ?? plan.sector} · stop $${px(plan.stop)} (${(plan.stopPct * 100).toFixed(1)}% below) · expires in 2 min — no answer = not placed`,
		ttlMs: CONFIRM_TTL,
		url: siteUrl("#/live")
	});
	addLiveLog("confirm", `Waiting for your Confirm: BUY ${plan.sym} ~${money(plan.sizeUsd)}.`);
	promise.then((decision) => serial(async () => {
		if (decision !== "confirm") {
			addLiveLog("confirm", `${plan.sym}: ${decision === "reject" ? "rejected" : "no answer in time"} — not placed.`);
			return;
		}
		if (loadLive().mode !== "confirm") {
			addLiveLog("confirm", `${plan.sym}: confirmed, but automatic trading was switched off — not placed.`);
			return;
		}
		if ((latestPrices[plan.sym] ?? plan.price) > plan.price * 1.01) {
			addLiveLog("confirm", `${plan.sym}: confirmed, but the price moved more than 1% while waiting — not placed.`);
			return;
		}
		const why = await blocker();
		if (why) {
			addLiveLog("error", `${plan.sym}: confirmed, but ${why}`);
			return;
		}
		const c = client();
		const checked = sizeEntry(paper, await readAccount(c));
		if (checked.skip) {
			addLiveLog("confirm", `Skipped ${plan.sym}: ${checked.skip}`);
			return;
		}
		const claim = await claimTrade(paper.id);
		if (claim !== "mine") {
			addLiveLog("confirm", `${plan.sym}: ${claim === "taken" ? "your other device already placed this trade" : "could not check whether another device already placed this trade"} — not placed here.`);
			return;
		}
		await placeEntry(c, {
			...checked,
			sizeUsd: Math.min(plan.sizeUsd, checked.sizeUsd)
		});
	})).catch(() => addLiveLog("error", "Could not complete the confirmed entry. Check order status."));
}
// src/server/desk.js
var LEASE_S = 240;
var SCAN_MS = 9e4;
var WORK_MS = 105e3;
var LIVE = "pp_live_auto_v1";
var LEDGER = "pp_twelvedata_ledger_v1";
var DAILY = "pp_desk_daily_v1";
var HOUR = 36e5;
var put = (key, value) => value ? localStorage.setItem(key, value) : localStorage.removeItem(key);
function coinbaseKeys() {
	const key = parseCoinbaseKeyJson(env("COINBASE_KEY_JSON"));
	return key?.apiKey && key?.apiSecret ? key : null;
}
async function readPortfolio(user) {
	const [row] = await db(`paper_portfolios?user_id=eq.${user}&select=revision,portfolio`);
	const p = row?.portfolio;
	if (!row) throw new Error("There is no shared paper portfolio yet. Open the site as Admin and choose one.");
	if (p.account?.version !== 1 || !Number.isFinite(p.account.cash) || !Array.isArray(p.account.trades) || typeof p.settings?.auto !== "boolean") throw new Error("The shared paper portfolio could not be read.");
	return {
		revision: row.revision,
		account: p.account,
		settings: p.settings
	};
}
async function savePortfolio(user, revision, { account, settings }) {
	try {
		return (await db(`paper_portfolios?user_id=eq.${user}&revision=eq.${revision}`, {
			method: "PATCH",
			body: {
				portfolio: {
					account,
					settings
				},
				revision: revision + 1
			},
			prefer: "return=representation"
		})).length === 1;
	} catch {
		const now = await readPortfolio(user);
		return now.revision === revision + 1 && now.account.lastUpdate === account.lastUpdate;
	}
}
async function checkKey(keys) {
	try {
		const p = await createCoinbaseClient(keys.apiKey, keys.apiSecret).getKeyPermissions();
		return {
			at: Date.now(),
			set: true,
			ok: true,
			view: !!p?.can_view,
			trade: !!p?.can_trade,
			transfer: !!p?.can_transfer
		};
	} catch (e) {
		return {
			at: Date.now(),
			set: true,
			ok: false,
			error: describeCoinbaseError(e).summary
		};
	}
}
async function runDeskServer() {
	const started = Date.now();
	const run = crypto.randomUUID();
	const job = await rpc("desk_server_begin", {
		run,
		seconds: LEASE_S
	});
	if (!job) return "off or already running";
	const state = job.state ?? {};
	const desk = {
		watch: {},
		external: {},
		log: [],
		passed: [],
		rebounds: [],
		...state.desk
	};
	const sent = state.sent ?? {};
	const keys = coinbaseKeys();
	let key = keys ? state.key : { set: false };
	let stocks = state.stocks ?? { at: 0 };
	const skipStocks = !usMarketStatus(started).open && stocks.ready && started - stocks.at < HOUR;
	let ok, note, phoneError = null;
	put(LIVE, JSON.stringify(state.live ?? {}));
	put(LEDGER, state.ledger);
	put(KEY_STORAGE, keys && JSON.stringify(keys));
	put(TD_KEY_STORAGE, env("TWELVE_DATA_KEY").trim());
	saveNotifySettings({
		browser: false,
		ntfy: {
			enabled: false,
			alertTopic: null,
			replyTopic: null
		},
		...job.notify
	});
	setClaimUser(job.user_id);
	const alert = async (a) => {
		const r = await notify(a);
		if (r.error) phoneError = r.error;
	};
	const snapshot = () => ({
		desk,
		sent,
		key,
		fails: state.fails ?? 0,
		stocks,
		live: loadLive(),
		ledger: localStorage.getItem(LEDGER)
	});
	setGuard(async (url, body) => {
		let mode;
		try {
			mode = await rpc("desk_server_save", {
				run,
				new_state: snapshot()
			});
		} catch {
			return "the record of this order could not be saved";
		}
		if (mode === "lost") return "this check took too long, the next one takes over";
		if (JSON.parse(body || "{}").side === "BUY" && mode !== "auto") return "live trading was switched off";
		return null;
	});
	const wanted = job.live_mode;
	if (loadLive().mode !== wanted) setMode(wanted, "you");
	let timer;
	const tooLong = new Promise((_, no) => {
		timer = setTimeout(() => no(/* @__PURE__ */ new Error("Reading the markets took too long. The next check tries again.")), SCAN_MS);
	});
	tooLong.catch(() => {});
	try {
		if (keys && (!key?.ok || started - (key.at ?? 0) > HOUR)) key = await Promise.race([tooLong, checkKey(keys)]);
		const before = await cacheGet(DAILY).catch(() => null);
		put(DAILY, before);
		const { revision, account, settings } = await readPortfolio(job.user_id);
		const st = {
			...structuredClone(desk),
			account,
			settings
		};
		let download = null;
		const scan = await Promise.race([tooLong, scanDesk({
			now: started,
			st,
			loadStocks: (...args) => {
				download = args;
			},
			settings: skipStocks ? {
				...settings,
				sectors: {
					...settings.sectors,
					...Object.fromEntries(STOCK_SECTORS.map((x) => [x.id, false]))
				}
			} : settings,
			followStocks: Object.values(loadLive().positions).filter((p) => p.asset === "stock").map((p) => p.sym)
		})]);
		clearTimeout(timer);
		const saved = await savePortfolio(job.user_id, revision, st);
		Object.assign(desk, {
			watch: {
				...desk.watch,
				...st.watch
			},
			external: st.external,
			last: { groups: st.last.groups.map(({ id, brief }) => ({
				id,
				brief: brief && { allowLong: brief.allowLong }
			})) }
		});
		if (saved) {
			desk.log = st.log.slice(0, 40);
			for (const a of tradeAlerts(scan.res.opened, scan.closed)) alert(a);
		}
		const once = (id, a) => {
			if (!sent[id]) {
				sent[id] = started;
				alert(a);
			}
		};
		for (const { key: id, alert: a } of signalAlerts(scan.res.groups, started)) once(id, a);
		for (const [id, at] of Object.entries(sent)) if (started - at > 192 * HOUR) delete sent[id];
		if (wanted === "auto") await runLiveCycle({
			now: started,
			account: saved ? st.account : (await readPortfolio(job.user_id)).account,
			prices: scan.live,
			stockMarketOpen: scan.marketOpen
		});
		ok = wanted !== "auto" || loadLive().lastCycle?.ok !== false;
		note = [
			saved ? "" : "Another device saved the portfolio first; its trades stand.",
			wanted === "auto" ? loadLive().lastCycle?.text : "",
			...scan.notices
		].filter(Boolean).join(" ");
		if (!scan.holds.groups.crypto && scan.cryptoMarket.BTC) {
			const { rebounds, fresh } = (await findRebounds({
				now: started,
				account: st.account,
				cryptoMarket: scan.cryptoMarket,
				live: scan.live,
				holds: scan.holds,
				history: desk.rebounds
			}))(desk.rebounds);
			desk.rebounds = rebounds;
			for (const r of fresh) once(`rebound|${r.key}`, reboundAlert(r));
		}
		const after = localStorage.getItem(DAILY);
		if (after && after !== before) await cacheSet(DAILY, after);
		if (download) await Promise.race([refreshStockDaily(...download).catch(() => {}), new Promise((r) => setTimeout(r, Math.max(0, WORK_MS - (Date.now() - started))))]);
	} catch (e) {
		ok = false;
		note = String(e?.message ?? e);
	}
	clearTimeout(timer);
	state.fails = ok ? 0 : (state.fails ?? 0) + 1;
	if (state.fails === 3) alert({
		title: "Trading server problem",
		message: `The last 3 checks failed: ${note}`,
		priority: 5,
		url: "#/live"
	});
	await settled(1e4);
	const live = loadLive();
	if (!skipStocks) {
		const d = stockDataStatus();
		stocks = {
			at: started,
			ready: d.keySet && d.total > 0 && d.pending.length === 0 && !d.refreshing,
			set: d.keySet,
			loaded: d.loaded,
			total: d.total,
			error: d.error
		};
	}
	const end = {
		run,
		new_state: snapshot(),
		was_ok: ok,
		took: Date.now() - started,
		run_note: note,
		stop_live: wanted === "auto" && live.mode === "off",
		new_status: {
			note,
			ok,
			phoneError,
			coinbase: key,
			stocks,
			runs: await rpc("desk_server_runs_summary").catch(() => null),
			log: desk.log.slice(0, 10),
			live: {
				positions: live.positions,
				log: live.log.slice(0, 20),
				lastCycle: live.lastCycle,
				account: live.account
			}
		}
	};
	for (let i = 0;; i++) try {
		await rpc("desk_server_end", end);
		break;
	} catch (e) {
		if (i === 2) throw e;
		await new Promise((r) => setTimeout(r, 1e3));
	}
	return ok ? "ok" : `problem: ${note}`;
}
async function handle(req) {
	const token = req.headers.get("x-desk-token") ?? "";
	if (req.method !== "POST" || !token || !await rpc("desk_server_token_ok", { token }).catch(() => false)) return new Response("Not allowed", { status: 401 });
	const work = runDeskServer().then((r) => console.log(`desk: ${r}`), (e) => console.error(`desk failed: ${e?.message ?? e}`));
	if (globalThis.EdgeRuntime?.waitUntil) globalThis.EdgeRuntime.waitUntil(work);
	else await work;
	return new Response("Started", { status: 202 });
}
export { handle, runDeskServer };
