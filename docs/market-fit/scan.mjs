// Read-only Stellar Mainnet collection. No wallet, signer or transaction submission.
// Private rows stay in memory. The CLI outputs only the aggregate and one anonymous example.
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Account, Address, Asset, Contract, Networks, TransactionBuilder,
  nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { screen, units, format } from './model.mjs';

export const pools = [
  'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD',
  'CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO',
];
const oracle = 'CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS';
const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const usd = new Asset('USDC', issuer);
const [xlm, usdc] = [Asset.native(), usd].map(a => a.contractId(Networks.PUBLIC));
const url = 'https://rpc.mainnet.stellar.gateway.fm';
const horizon = 'https://horizon.stellar.org';
const exchange = 'https://api.binance.com/api/v3';
const encode = value => value.toXDR('base64');
const sym = xdr.ScVal.scvSymbol, vec = xdr.ScVal.scvVec;
const addr = id => new Address(id).toScVal();
export const stringify = data => JSON.stringify(data, (_, v) => typeof v === 'bigint' ? String(v) : v, 2)
  .replace(/\[\s+("[\d.]+",)\s+(\d+,)\s+(\d+)\s+\]/g, '[$1 $2 $3]');

async function read(endpoint, body) {
  const started = new Date().toISOString();
  const res = await fetch(endpoint, {signal: AbortSignal.timeout(18000), ...body && {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  }});
  assert(res.ok, new URL(endpoint).hostname + ' HTTP ' + res.status);
  const data = await res.json();
  return {started, ended: new Date().toISOString(), ledger: res.headers.get('latest-ledger'), data};
}

async function rpc(method, params = {}) {
  assert(['getNetwork', 'getLedgerEntries', 'getFeeStats', 'simulateTransaction'].includes(method));
  const {data} = await read(url, {jsonrpc: '2.0', id: 1, method, params});
  assert(data.result, data.error?.message);
  return data.result;
}

function getter(id, name, ...args) {
  assert([oracle, ...pools].includes(id) && ['decimals', 'lastprice', 'get_reserve'].includes(name));
  const source = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');
  const tx = new TransactionBuilder(source, {fee: '100', networkPassphrase: Networks.PUBLIC})
    .addOperation(new Contract(id).call(name, ...args)).setTimeout(0).build();
  return rpc('simulateTransaction', {transaction: tx.toXDR()});
}

function key(contract, field, temporary = false) {
  return encode(xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(contract).toScAddress(), key: field,
    durability: temporary ? xdr.ContractDataDurability.temporary : xdr.ContractDataDurability.persistent
  })));
}

function keysFor(pool, who) {
  const auction = nativeToScVal({auct_type: 0, user: who},
    {type: {auct_type: ['symbol', 'u32'], user: ['symbol', 'address']}});
  const result = {
    position: key(pool, vec([sym('Positions'), addr(who)])),
    auction: key(pool, vec([sym('Auction'), auction]), true)
  };
  if (who.startsWith('G')) {
    const accountId = new Address(who).toScAddress().accountId;
    result.wallet = encode(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId})));
    result.line = encode(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({
      accountId, asset: usd.toTrustLineXdrObject()
    })));
  }
  return result;
}

const footprint = id => encode(new Contract(id).getFootprint());
const poolKeys = p => [footprint(p), key(p, sym('ResList')), key(xlm, vec([sym('Balance'), addr(p)]))];
const discovery = p => 'https://api.stellarindex.io/v1/lending/pools/' + p +
  '/top-accounts?side=borrow&asset=' + usdc + '&limit=100';
const assetParams = prefix => prefix + '_asset_type=credit_alphanum4&' +
  prefix + '_asset_code=USDC&' + prefix + '_asset_issuer=' + issuer;
const bookUrl = horizon + '/order_book?selling_asset_type=native&' + assetParams('buying') + '&limit=100';
const pathUrl = amount => horizon + '/paths/strict-receive?source_assets=native&' +
  assetParams('destination') + '&destination_amount=' + format(amount);
const bidsUrl = exchange + '/depth?symbol=XLMUSDC&limit=100';

function owners(index, i) {
  const d = index[i].data.data;
  assert(d.pool === pools[i] && d.asset === usdc && d.side === 'borrow');
  return [...new Set(d.rows.map(r => r.account))];
}

export async function collect() {
  const network = await rpc('getNetwork');
  assert.equal(network.passphrase, Networks.PUBLIC);
  const index = await Promise.all(pools.map(p => read(discovery(p))));
  const rules = await read(exchange + '/exchangeInfo?symbol=XLMUSDC');
  const fees = await rpc('getFeeStats');
  const keys = [...new Set(pools.flatMap((p, i) => [...poolKeys(p),
    ...owners(index, i).flatMap(w => Object.values(keysFor(p, w)))]))];
  const chunks = [];
  for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  for (let attempt = 0; attempt < 8; attempt++) {
    const start = new Date().toISOString();
    const [pages, prices, reserves] = await Promise.all([
      Promise.all(chunks.map(keys => rpc('getLedgerEntries', {keys}))),
      Promise.all([getter(oracle, 'decimals'), ...[xlm, usdc].map(a =>
        getter(oracle, 'lastprice', vec([sym('Stellar'), addr(a)])))]),
      Promise.all(pools.flatMap(p => [xlm, usdc].map(a => getter(p, 'get_reserve', addr(a)))))
    ]);
    const ledger = pages[0].latestLedger;
    if (![...pages, ...prices, ...reserves].every(s => s.latestLedger === ledger)) {
      await pause(1400);
      continue;
    }
    const raw = {network, index, rules, start, ledger, keys: chunks, pages, prices, reserves, fees};
    let block;
    for (let n = 0; n < 6 && !block; n++) {
      if (n) await pause(1200);
      block = await read(horizon + '/ledgers/' + ledger).catch(() => null);
    }
    assert(block, 'Ledger not yet available on Horizon');
    raw.header = block.data;
    const {example} = summarize(raw);
    if (example) {
      const amount = BigInt(example.payoff);
      [raw.book, raw.path, raw.bids] = await Promise.all([read(bookUrl), read(pathUrl(amount)), read(bidsUrl)]);
    }
    return raw;
  }
  throw Error('Could not align the reads or obtain the ledger header. Retry the scan.');
}

function walletInfo(entries, k, base) {
  const a = entries.get(k.wallet)?.value, line = entries.get(k.line)?.value;
  if (!a) return {};
  const [master, low, medium] = a.thresholds.toBytes();
  const sponsors = a.ext.value?.ext.value;
  const count = 2 + a.numSubEntries + (sponsors?.numSponsoring ?? 0) - (sponsors?.numSponsored ?? 0);
  const free = a.balance - BigInt(count) * base - (a.ext.value?.liabilities.selling ?? 0n);
  return {canSign: master >= Math.max(1, low, medium), xlmFree: free > 0n ? free : 0n,
    balance: line?.balance, usdcFree: (line?.flags & 1) ?
      line.balance - (line.ext.value?.liabilities.selling ?? 0n) : null};
}

function decode(sim) {
  assert(!sim.error && !sim.restorePreamble && sim.results?.length === 1 && !sim.results[0].auth?.length);
  return scValToNative(xdr.ScVal.fromXDR(sim.results[0].xdr, 'base64'));
}

export function summarize(raw) {
  const {header, index, ledger, prices, reserves, pages, fees} = raw;
  assert.equal(raw.network.passphrase, Networks.PUBLIC);
  const asOf = Date.parse(header.closed_at) / 1000;
  assert.equal(ledger, header.sequence);
  assert([...pages, ...prices, ...reserves].every(s => s.latestLedger === ledger));
  const entries = new Map(pages.flatMap((page, i) => page.entries.map(e => {
    assert(raw.keys[i].includes(e.key) && (!e.liveUntilLedgerSeq || e.liveUntilLedgerSeq >= ledger));
    return [e.key, xdr.LedgerEntryData.fromXDR(e.xdr, 'base64')];
  })));
  const value = k => scValToNative(entries.get(k).value.val);
  const [decimals, x, u] = prices.map(decode);
  assert.equal(decimals, 7);
  for (const q of [x, u]) assert(q.price > 0n && q.timestamp <= asOf && q.timestamp >= asOf - 86400);
  const assets = {xlm, usdc, issuer, oracle, decimals, x, u};
  const markets = pools.map((pool, i) => {
    const [instanceKey, listKey, balanceKey] = poolKeys(pool);
    const instance = entries.get(instanceKey).value.val.instance;
    const config = scValToNative(xdr.ScVal.scvMap(instance.storage)).Config;
    const list = value(listKey), balance = value(balanceKey);
    const [X, U] = reserves.slice(i * 2, i * 2 + 2).map(decode);
    assert(config.oracle === oracle && [0, 1, 2, 3].includes(config.status) && balance.authorized);
    for (const [r, asset] of [[X, xlm], [U, usdc]]) {
      assert(r.asset === asset && list[r.config.index] === asset && r.config.enabled &&
        r.config.decimals === 7 && r.scalar === units && r.data.last_time === BigInt(asOf));
    }
    const market = {pool, wasm: instance.executable.wasmHash.toString(), config, X, U, cash: balance.amount};
    const positions = [];
    assert.equal(market.wasm, 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e');
    for (const who of owners(index, i)) {
      const k = keysFor(pool, who);
      assert(Object.values(k).every(k => raw.keys.some(chunk => chunk.includes(k))));
      if (!entries.has(k.position)) continue;
      const position = value(k.position);
      if (!(position.liabilities[U.config.index] > 0n)) continue;
      positions.push({who, ...position, auction: entries.has(k.auction),
        ...walletInfo(entries, k, BigInt(header.base_reserve_in_stroops))});
    }
    const discoveryData = index[i].data;
    const discoveryInfo = {rows: discoveryData.data.rows.length, asOf: discoveryData.as_of,
      lowerBound: discoveryData.data.lower_bound, stale: discoveryData.flags?.stale};
    return {market, positions, discoveryInfo};
  });
  const depth = raw.book?.data.bids.map(b => [b.amount, b.price_r.n, b.price_r.d]);
  const result = screen(markets, assets, depth);
  const data = {network: 'Stellar Mainnet', ledger, closedAt: header.closed_at, hash: header.hash,
    protocol: header.protocol_version, baseReserve: header.base_reserve_in_stroops,
    sources: {rpc: url, horizon, discovery: pools.map(discovery)}, assets, ...result};
  if (raw.book) {
    const {book, bids, path, rules} = raw;
    const spec = rules.data.symbols.find(s => s.symbol === 'XLMUSDC');
    const filter = type => spec.filters.find(f => f.filterType === type);
    const records = path.data._embedded.records;
    assert(records.every(r => r.destination_asset_code === 'USDC' && r.destination_asset_issuer === issuer &&
      r.source_asset_type === 'native' && r.destination_amount === format(BigInt(result.example.payoff))));
    assert(book.data.base.asset_type === 'native' && book.data.counter.asset_code === 'USDC' &&
      book.data.counter.asset_issuer === issuer);
    const direct = records.filter(r => !r.path.length).map(r => r.source_amount);
    const timing = r => ({started: r.started, ended: r.ended, ledger: r.ledger});
    data.pricing = {
      classic: {...timing(book), url: bookUrl, bids: depth},
      receive: {...timing(path), url: pathUrl(BigInt(result.example.payoff)), direct,
        routes: records.length, best: records.map(r => r.source_amount).sort((a,b) => Number(a)-Number(b))[0]},
      dealer: {...timing(bids), url: bidsUrl, update: bids.data.lastUpdateId, bids: bids.data.bids.slice(0, 1),
        symbol: spec.symbol, status: spec.status, lot: filter('LOT_SIZE').stepSize,
        tick: filter('PRICE_FILTER').tickSize, min: filter('NOTIONAL')?.minNotional ?? filter('MIN_NOTIONAL')?.minNotional},
      classicFeeStroops: fees.inclusionFee.p50, feeLedger: fees.latestLedger
    };
  }
  return JSON.parse(stringify(data));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(stringify(summarize(await collect())));
