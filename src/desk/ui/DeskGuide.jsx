// "How the desk decides" — the three agents, the hard rules, and an honest
// summary of how the strategy tested.
import { Link } from 'react-router-dom';
import { Card, SectionLabel } from './atoms';

const AGENTS = [
  ['Briefing', 'Every hour it reads the news, the Fear & Greed index and the balance. For crypto it checks Bitcoin against its 200-day average; for each stock sector it checks the S&P 500 and the sector\'s own ETF. It tells the Scout where buying is allowed.'],
  ['Scout', 'Takes a quick look at every chart with the lines drawn — 28 coins and about 70 stocks across pharma & biotech, AI, science, oil & gas, utilities and tech. A daily close through the breakout line is an open opportunity; close but not there yet is saved for later, for up to 7 days.'],
  ['Analyst', 'Works up each open candidate in full. A few must-pass checks decide, and a longer checklist supports the call. Approved trades from every sector are ranked together, strongest first.'],
];

const STOCK_RULES = [
  'Two setups. Breakouts: the S&P 500 must be above a rising 200-day average, and the sector ETF must be trending up and beating the S&P 500.',
  'Only leaders: above their 50/150/200-day averages, within 15% of the 52-week high, and in the top 30% for relative strength.',
  'Buy the close at a new 52-week high or above a 10-week base, at most 5% (and 1 daily range) above the line.',
  'Stop 2 daily ranges below entry, never more than 8%; it moves to breakeven once the trade is up by its risk, then trails.',
  'Dips in uptrends (any market): a stock still above its 200-day average whose 2-day RSI falls to 10 or less is bought with a limit order 1% under that close, good for the next session only. It is sold when it closes back above its 5-day average, at a stop 3 daily ranges under the signal, or after two weeks.',
  'Buying dips in stocks that are below their 200-day average had no edge in testing, so the desk does not.',
  'No commission on Coinbase stocks. Pharma positions are half size because FDA news can gap them.',
];

const RULES = [
  'Paper stop risk starts at 1%. Up to 1.15% requires an uptrend, positive 30-day return, at least 1.2× volume and a close in the top 35% of the day. A Fear & Greed reading of 80 or higher blocks the increase.',
  'At most 4 paper positions and 85% invested at entry, at most 2 in one sector, and 2 new trades a day.',
  'It stops opening trades for the day after a 2% loss.',
  'It only buys where the Briefing allows it — no forcing trades on quiet days.',
  'Crypto trades must be big enough that Coinbase\'s roughly 1.8% round-trip fees are a small part of the risk.',
];

// Backtests through the desk's own code (scripts/desk-backtest.mjs, scripts/desk-backtest-stocks.mjs).
const RECORDS = [
  {
    title: 'Stocks: breakouts + dips in uptrends',
    note: 'Daily prices for the desk\'s ~70 stocks and sector funds, Jan 2017 – Dec 2026, through the desk\'s own code with its position limits. The dip rule was chosen on 2017–2021 and judged on 2022–2026.',
    figures: [['Total result', '+105.4%', 'text-green-400'], ['2022–2026 (test)', '+19.7%', 'text-green-400'], ['Worst drop', '-13.5%', 'text-red-400'], ['Trades', '852 (58% won)', 'text-white']],
    years: [['2017', '+8.4%'], ['2018', '-1.4%'], ['2019', '+15.0%'], ['2020', '+15.1%'], ['2021', '+19.4%'], ['2022', '+5.3%'], ['2023', '+9.8%'], ['2024', '+5.0%'], ['2025', '-5.6%'], ['2026', '+7.7%']],
  },
  {
    title: 'Crypto: breakouts while Bitcoin is in an uptrend',
    note: 'Daily Coinbase candles for 28 coins, Jul 2021 – Dec 2026, fees and slippage included.',
    figures: [['Total result', '+8.5%', 'text-green-400'], ['Worst drop', '-12.1%', 'text-red-400'], ['Trades', '63 (33% won)', 'text-white'], ['2022 crash', 'no trades', 'text-white']],
    years: [['2021 (Jul–)', '-1.9%'], ['2022', '+0.0%'], ['2023', '+18.9%'], ['2024', '-1.1%'], ['2025', '-5.5%'], ['2026', '-0.4%']],
  },
];

const CAVEATS = [
  'Holding an S&P 500 fund made +263% over the same 10 years: the stock desk aims for steadier results with much smaller drops, not to beat the index.',
  'The stock list is today\'s companies, which flatters any backtest a little (stocks that later failed are missing).',
  'The dip edge has weakened in recent years (2025 lost 5.6%) — it was strongest before 2022.',
  'For crypto, seven ways of buying the dip (oversold bounces, selling climaxes, support bounces, "cheap vs the 200-day average", coins that fell more than Bitcoin, strength in weak markets, statistical cycle timing) all lost money after Coinbase fees in 2025–2026. Holding Bitcoin lost 42% over that time; the desk stayed near flat.',
  'A backtest is not a promise. It describes the past, not what happens next.',
];

function TrackRecord({ record }) {
  return (
    <div className="space-y-2">
      <div>
        <div className="text-xs font-semibold text-white">{record.title}</div>
        <p className="text-[11px] text-[#8b949e] leading-relaxed">{record.note}</p>
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {record.figures.map(([label, value, tone]) => (
          <div key={label} className="rounded-md bg-[#161b22] border border-[#30363d] px-2 py-1.5">
            <dt className="text-[10px] text-[#484f58] uppercase tracking-wider">{label}</dt>
            <dd className={`text-sm font-mono font-bold ${tone}`}>{value}</dd>
          </div>
        ))}
      </dl>
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-x-3 gap-y-1">
        {record.years.map(([year, value]) => (
          <div key={year} className="flex items-baseline justify-between gap-2 text-xs">
            <dt className="text-[#8b949e]">{year}</dt>
            <dd className={`font-mono ${value.startsWith('-') ? 'text-red-400' : value.startsWith('+0.0') ? 'text-[#8b949e]' : 'text-green-400'}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function DeskGuide() {
  return (
    <Card className="p-4 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-white">How the desk decides</h2>
        <p className="text-xs text-[#8b949e] mt-0.5">Three agents, each handing its conclusion to the next, across crypto and six stock sectors. Crypto trades are rare and wait for Bitcoin&apos;s uptrend; stock dip buys come a couple of times a week.</p>
      </div>

      <ol className="space-y-2.5">
        {AGENTS.map(([name, text], i) => (
          <li key={name} className="flex gap-2.5">
            <span className="w-5 h-5 rounded-full bg-[#21262d] text-[#8b949e] inline-flex items-center justify-center text-[10px] font-bold font-mono flex-shrink-0 mt-0.5">{i + 1}</span>
            <p className="text-xs text-[#8b949e] leading-relaxed"><span className="text-white font-semibold">{name}.</span> {text}</p>
          </li>
        ))}
      </ol>

      <div>
        <SectionLabel className="mb-2">The rules it will not break</SectionLabel>
        <ul className="space-y-1.5">
          {RULES.map((r) => (
            <li key={r} className="flex gap-2 text-xs text-[#8b949e] leading-relaxed">
              <span className="w-1 h-1 rounded-full bg-[#484f58] flex-shrink-0 mt-[7px]" aria-hidden="true" />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <SectionLabel className="mb-2">How stocks are handled differently</SectionLabel>
        <ul className="space-y-1.5">
          {STOCK_RULES.map((r) => (
            <li key={r} className="flex gap-2 text-xs text-[#8b949e] leading-relaxed">
              <span className="w-1 h-1 rounded-full bg-[#484f58] flex-shrink-0 mt-[7px]" aria-hidden="true" />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="rounded-lg border border-[#30363d] bg-[#1c2128] p-3 space-y-3">
        <SectionLabel className="mb-1">Earlier strategy backtests · previous limits</SectionLabel>
        {RECORDS.map((r) => <TrackRecord key={r.title} record={r} />)}
        <p className="text-[11px] text-[#8b949e] leading-relaxed">Worst drop is the largest peak-to-trough fall along the way.</p>

        <ul className="space-y-1 border-t border-[#30363d] pt-2.5">
          {CAVEATS.map((c) => (
            <li key={c} className="flex gap-2 text-[11px] text-[#8b949e] leading-relaxed">
              <span className="w-1 h-1 rounded-full bg-[#484f58] flex-shrink-0 mt-[7px]" aria-hidden="true" />
              <span>{c}</span>
            </li>
          ))}
        </ul>
        <p className="text-[11px] text-[#8b949e] leading-relaxed">
          The paper account on the <Link to="/paper" className="text-[#58a6ff] hover:underline">Portfolio page</Link> is the real test before any live money.
        </p>
      </div>
    </Card>
  );
}
