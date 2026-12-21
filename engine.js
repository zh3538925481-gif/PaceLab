/* 赛段用时预估引擎 — 纯 JS，零依赖，浏览器 / Node 都能跑
 * 物理模型：动能递推
 *   θ = atan(坡度)，ds = 水平距离 / cosθ
 *   ΔK = η·P·Δt − [m·g·(sinθ + Crr·cosθ) + 0.5·ρ·CdA·(v+w)|v+w|] · ds
 * 功率分配：恒功率基准 + W′ 余额动态规划 + 连续速度回放及局部搜索
 * W′ 余额：CP 以上线性消耗，CP 以下可按微分模型指数恢复。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.PacingEngine = factory();
    root.PacingEngine.workerSource = 'const engine=(' + factory.toString() + ')();onmessage=e=>postMessage(engine.analyze(e.data.route,e.data.params));';
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const G = 9.80665;
  // Single-file formation scenarios. Rounded reductions (%) evaluated from
  // the position fit described in the PaceLab README. Not peloton measurements.
  const cuts=[[0],[2,45],[3,48,55],[3,48.2,57.5,59.4],[4,48,58.2,60.6,61.2],
    [4.1,47.4,58.9,61.9,62.7,62.9],[4.1,47.4,59.1,62.3,63.2,63.4,63.5],
    [4.1,47.5,59.6,63,64,64.2,64.3,64.3]];
  function reduction(n,pos,rotate) {
    const list=cuts[n-1];
    return (rotate?list.reduce((a,b)=>a+b,0)/n:list[pos-1])/100;
  }
  const density=h=>1.225*Math.exp(-h*9.80655*.0289644/(8.3144598*288.15));
  function steady(p) {
    const cos=1/Math.hypot(1,p.grade), m=p.mass*G*cos;
    const rho=density(p.alt), draft=reduction(p.n,p.pos,p.rotate);
    function split(v,cut) {
      const rel=v+p.wind,scale=v/p.eff;
      const gravity=m*p.grade*scale,rolling=m*p.crr*scale;
      const air=.5*rho*p.cda*rel*Math.abs(rel)*(rel>0?1-cut:1)*scale;
      return {gravity,rolling,air,total:gravity+air+rolling};
    }
    let lo=0,hi=150;
    for(let j=0;j<70;j++){
      let v=(lo+hi)/2;
      if(split(v,draft).total>p.power)hi=v;else lo=v;
    }
    const v=(lo+hi)/2;
    return {v,time:p.distance/v,draft,rho, ...split(v,draft),
      riders:cuts[p.n-1].map(k=>split(v,k/100).total)};
  }

  // UI presets are adjustable starting values for solo riding, not a fitted CdA model.
  const positions = [
    ['休闲骑行', '上身较直，平把或高把位，日常衣物', 0.46],
    ['公路训练', '公路车握手变，手肘微屈，合身骑行服', 0.32],
    ['公路竞赛', '低趴收肘，前臂接近水平，紧身竞赛服', 0.275],
    ['TT 计时', '计时车使用休息把，头肩收低，穿连体服', 0.225]
  ];
  const surfaces = [['光滑沥青',0.0032],['普通沥青',0.004],['粗糙沥青',0.006],['接缝水泥路',0.007],['压实碎石路',0.011]];
  const tires = [['竞赛光头胎',0.85],['日常公路胎',1],['耐磨防刺胎',1.22],['带齿宽胎',1.45]];
  function estimate(height, weight, position, surface, tire) {
    const size = Math.pow(height/175, 0.725) * Math.pow(weight/70, 0.425);
    const cda = 0.045 + (positions[position][2] - 0.045) * size;
    const crr = surfaces[surface][1] * tires[tire][1];
    return { cda: +cda.toFixed(3), crr: +crr.toFixed(5) };
  }

  // Expected solo-climb resistance, independent of the meter reading.
  // Each preset describes a typical riding posture and tyre setup.
  const bikes = [
    ['公路车',.35,1],['TT 计时车',.26,1],['砾石车',.39,1.28],
    ['山地车',.46,1.75],['平把通勤车',.50,1.38]
  ];
  const kits = [
    ['休闲入门',1.13,1.20],['日常训练',1,1],
    ['竞赛配置',.93,.91],['极致优化',.87,.84]
  ];
  function climbResistance(p){
    const bike=bikes[p.type],kit=kits[p.kit];
    const scale=(p.height/175)**.725*(p.weight/70)**.425;
    return {
      cda:.045+(bike[1]*kit[1]-.045)*scale,
      crr:surfaces[p.road][1]*bike[2]*kit[2]
    };
  }
  function checkClimb(p){
    const {cda,crr}=climbResistance(p);
    const d=p.distance, t=p.seconds, mass=p.weight+p.bike, speed=d/t;
    const gain=p.gain??(d*p.grade/Math.hypot(1,p.grade));
    if(!(gain>0&&gain<d&&Number.isFinite(speed)&&speed>0&&mass>0&&p.power>0))
      throw Error('请检查距离、净高差、用时和功率。');
    const grade=gain/Math.sqrt(d*d-gain*gain);
    if(grade>.600001)throw Error('平均坡度超过 60%，请核对距离单位和高差。');
    if(speed>30)throw Error('均速超过 108 km/h，请核对距离和用时。');
    const rho=density(p.alt??0),wind=p.wind??0,windRange=p.windRange??1;
    const eff=p.hub?1:.97;
    function evaluate(m,h,cd,cr,w,eta){
      const rel=speed+w, gravity=m*G*h/t;
      const rolling=m*G*cr*Math.sqrt(d*d-h*h)/t;
      const air=.5*rho*cd*rel*Math.abs(rel)*speed;
      const total=(gravity+rolling+air)/eta;
      return {gravity,rolling,air,drive:total*(1-eta),total};
    }
    const base=evaluate(mass,gain,cda,crr,wind,eff);
    if(!(base.total>0))throw Error('顺风提供的助力已超过爬坡需求，请换一段风更小的上坡。');
    // Simultaneous adverse/favourable assumptions, not a confidence interval.
    const dh=Math.max(2,gain*.01);
    function bound(sign){
      const w=wind+sign*windRange;
      const cd=cda*(1+sign*.15*Math.sign(speed+w));
      return Math.max(0,evaluate(mass+sign,clamp(gain+sign*dh,0,d),
        cd,crr*(1+sign*.25),w,p.hub?1:eff-sign*.01).total);
    }
    const low=bound(-1), high=bound(1),delta=p.power-base.total;
    const windDelta=sign=>evaluate(mass,gain,cda,crr,wind+sign*windRange,eff).total-base.total;
    return {...base,cda,crr,speed,grade,gain,dh,low,high,delta,windLow:windDelta(-1),windHigh:windDelta(1),
      airPct:100*base.air/base.total,deltaPct:100*delta/base.total,
      status:p.power<low?'low':p.power>high?'high':'within'};
  }

  function defaultParams() {
    return {
      mass: 80,        // kg 人+车总重
      cda: 0.32,       // m^2 风阻面积 CdA
      crr: 0.004,      // 滚阻系数
      eff: 0.97,       // 传动效率
      rho: 1.225,      // kg/m^3 空气密度
      wind: 0,         // m/s 逆风为正、顺风为负
      v0: 0,           // m/s 初始速度
      pmax: 500,       // W 功率上限
      cp: 250,         // W 临界功率
      recovery: true,  // W′bal differential model
      wPrime: 15000,   // J 无氧工作容量 W′
      reserve: 0.10,   // 终点最低 W′ 余额比例（0~0.99）
      speedLimit: 65,  // km/h 下坡限速（0 = 不限速）
      step: 10         // m 细网格水平步长
    };
  }

  function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
  function mean(arr) { let s = 0; for (const x of arr) s += x; return arr.length ? s / arr.length : 0; }

  // Skiba differential model, integrated exactly for constant step power.
  // Recovery time constant = W′ / (CP − P). See doi:10.1007/s00421-025-05912-0, Eq. 6.
  function balance(w,power,dt,p) {
    if(power>=p.cp)return w-(power-p.cp)*dt;
    if(!p.recovery||w>=p.wPrime)return w;
    return w+(p.wPrime-w)*(-Math.expm1(-(p.cp-power)*dt/p.wPrime));
  }
  function deduction(power, cp, dt) {
    return Math.max(0, power - cp) * dt;
  }

  // 水平距离（米）
  function haversine(a, b) {
    const R = 6371000;
    const toRad = function (d) { return d * Math.PI / 180; };
    const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
    const la1 = toRad(a.lat), la2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // ---------------- GPX ----------------
  // 解析 GPX 文本，返回 [{lat, lon, ele}]（ele 缺失为 NaN）
  function parseGPX(xmlText) {
    xmlText=String(xmlText||'').replace(/<(\/?)[\w.-]+:(trkpt|rtept|wpt|ele|trkseg)\b/g,'<$1$2');
    const primary=/<trkpt\b/.test(xmlText)?'trkpt':/<rtept\b/.test(xmlText)?'rtept':'wpt';
    const pts = [];
    const re = /<(trkpt|rtept|wpt)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
    let m;
    while ((m = re.exec(xmlText || ''))) {
      if(m[1]!==primary)continue;
      const attrs = m[2] || '';
      const body = m[3] || '';
      const latM = attrs.match(/\blat\s*=\s*["']([^"']+)["']/);
      const lonM = attrs.match(/\blon\s*=\s*["']([^"']+)["']/);
      if (!latM || !lonM) continue;
      const lat = parseFloat(latM[1]), lon = parseFloat(lonM[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180) continue;
      const eleM = body.match(/<ele>\s*([^<]+?)\s*<\/ele>/i);
      const ele = eleM ? parseFloat(eleM[1]) : NaN;
      pts.push({ lat, lon, ele: Number.isFinite(ele) ? ele : NaN });
    }
    if(primary==='trkpt'&&(xmlText.match(/<trkseg\b/g)||[]).length>1)pts.multipleSegments=true;
    return pts;
  }

  function interp(xs, ys, x) {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
    let lo = 0, hi = xs.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= x) lo = mid; else hi = mid;
    }
    const x0 = xs[lo], x1 = xs[hi];
    if (x1 === x0) return ys[hi];
    return ys[lo] + (ys[hi] - ys[lo]) * (x - x0) / (x1 - x0);
  }

  function median(arr) {
    const a = arr.slice().sort(function (x, y) { return x - y; });
    const n = a.length;
    return n % 2 ? a[(n - 1) / 2] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
  }

  // 把 GPX 轨迹点变成「高程剖面 + 自动分段」
  // 流程：去重复点 → 补缺失高程 → 按水平距离 10 m 重采样 → 高程去尖峰 → 40 m 窗口平滑（保留端点）→ 求坡度 → 自动切段
  function routeFromPoints(points, opts) {
    opts = opts || {};
    const stepM = opts.resampleStep || 10;
    const smoothWin = opts.smoothWindow || 40;
    const warnings = [];
    if(points?.multipleSegments)warnings.push('GPX 含多个轨迹段，段间按直线相连，请检查选段是否跨过中断点');
    const pts = (points || []).filter(function (p) {
      return p && Number.isFinite(p.lat) && Number.isFinite(p.lon);
    });
    if (pts.length < 2) {
      return { error: '轨迹点太少（至少 2 个不同位置的点）', warnings: warnings };
    }

    // 1) 去重复点（合并相邻 <0.05 m 的点）
    const clean = [];
    let dupCount = 0;
    for (const p of pts) {
      const last = clean[clean.length - 1];
      if (last && haversine(last, p) < 0.05) {
        dupCount++;
        if (!Number.isFinite(last.ele) && Number.isFinite(p.ele)) last.ele = p.ele;
        continue;
      }
      clean.push({ lat: p.lat, lon: p.lon, ele: Number.isFinite(p.ele) ? p.ele : NaN });
    }
    if (dupCount > 0) warnings.push('去掉了 ' + dupCount + ' 个重复点');
    if (clean.length < 2) return { error: '去掉重复点后不足 2 个点', warnings: warnings };

    // 2) 累计水平距离
    const cum = [0];
    for (let i = 1; i < clean.length; i++) cum.push(cum[i - 1] + haversine(clean[i - 1], clean[i]));
    const total = cum[cum.length - 1];
    if (total > 500000) return {error:'轨迹超过 500 km，请截取目标赛段再导入', warnings};
    if (!(total > 1)) return { error: '轨迹总距离太短（<1 m）', warnings: warnings };

    // 3) 缺失高程：先把已给出的高程去掉尖峰（在有效点里做 5 点中值检查），再插值补缺
    const missing = clean.reduce(function (n, p) { return n + (Number.isFinite(p.ele) ? 0 : 1); }, 0);
    const validIdx = [];
    for (let i = 0; i < clean.length; i++) if (Number.isFinite(clean[i].ele)) validIdx.push(i);
    const validEle = validIdx.map(function (i) { return clean[i].ele; });
    let spikeFixed = 0;
    if (validEle.length >= 3) {
      const vCopy = validEle.slice();
      for (let k = 1; k < validEle.length - 1; k++) {
        const a = Math.max(0, k - 2), b = Math.min(validEle.length - 1, k + 2);
        const med = median(validEle.slice(a, b + 1));
        // Sparse GPX vertices can mark real summits. Only suppress an abrupt
        // isolated jump in both directions, accounting for sample spacing.
        const h=validEle[k],l=validEle[k-1],r=validEle[k+1];
        const dl=cum[validIdx[k]]-cum[validIdx[k-1]],dr=cum[validIdx[k+1]]-cum[validIdx[k]];
        if (Math.abs(h-med)>5&&(h-l)*(h-r)>0&&Math.abs(h-l)>.4*dl&&Math.abs(h-r)>.4*dr) {
          vCopy[k] = med; spikeFixed++;
        }
      }
      for (let k = 0; k < validEle.length; k++) validEle[k] = vCopy[k];
    }
    if (spikeFixed > 0) warnings.push('修正了 ' + spikeFixed + ' 个高程尖峰点');
    const rawEle = clean.map(function (p) { return p.ele; });
    if (validIdx.length === 0) {
      for (let i = 0; i < rawEle.length; i++) rawEle[i] = 0;
      warnings.push('GPX 没有高程数据，按平路（坡度 0）处理');
    } else {
      for (let k = 0; k < validIdx.length; k++) rawEle[validIdx[k]] = validEle[k];
      if (missing > 0) {
        warnings.push('有 ' + missing + ' 个点缺高程，已用前后点线性补齐');
        const vx = validIdx.map(function (i) { return cum[i]; });
        for (let i = 0; i < rawEle.length; i++) {
          if (!Number.isFinite(rawEle[i])) rawEle[i] = interp(vx, validEle, cum[i]);
        }
      }
    }

    // 4) 按 10 m 水平距离重采样（含终点）
    const nSeg = Math.max(1, Math.ceil(total / stepM));
    const xs = [], esRaw = [];
    for (let i = 0; i <= nSeg; i++) {
      const d = Math.min(total, i * stepM);
      xs.push(d);
      esRaw.push(interp(cum, rawEle, d));
    }
    let xsFinal = xs, esFinal = esRaw;
    // 如果最后一段太短（<1 m）就去掉终点重复
    if (xs.length > 2 && xs[xs.length - 1] - xs[xs.length - 2] < 1) {
      xsFinal = xs.slice(0, -1);
      esFinal = esRaw.slice(0, -1);
      xsFinal[xsFinal.length - 1] = total;
      esFinal[esFinal.length - 1] = esRaw[esRaw.length - 1];
    }

    // 5) 去尖峰：窗口 5 的中值滤波，偏离中值 > 2 m 的点替换为中值（两遍）
    let des = esFinal.slice();
    for (let pass = 0; pass < 2; pass++) {
      const src = des.slice();
      for (let i = 2; i < src.length - 2; i++) {
        const med = median(src.slice(i - 2, i + 3));
        if (Math.abs(src[i] - med) > 2) des[i] = med;
      }
    }
    // 6) 平滑：约 40 m 窗口盒式平均（10 m 采样 = ±2 点），保留端点
    const half = Math.max(1, Math.round(smoothWin / 2 / stepM));
    const smooth = des.slice();
    for (let i = 1; i < des.length - 1; i++) {
      const a = Math.max(0, i - half), b = Math.min(des.length - 1, i + half);
      let s = 0;
      for (let k = a; k <= b; k++) s += des[k];
      smooth[i] = s / (b - a + 1);
    }
    smooth[0] = des[0];
    smooth[smooth.length - 1] = des[des.length - 1];

    // 7) 每段 10 m 的坡度，自动切段
    const sourceWarnings=warnings.slice();
    const route = segmentFromProfile(xsFinal, smooth, warnings);
    // Keep the smoothed grades inside each pacing interval. The final cell
    // absorbs rounding of the reported distance, not the elevation profile.
    let at = 0;
    for (const seg of route) {
      seg.cells = [];
      let left = seg.dist;
      while (left > 0.005 && at + 1 < xsFinal.length) {
        let dx = xsFinal[at+1] - xsFinal[at];
        if (Math.abs(left-dx)<0.01) dx=left;
        seg.cells.push({dx,grade:(smooth[at+1]-smooth[at])/dx});
        left -= dx;
        at++;
      }
    }
    return {
      ok: true,
      route: route,
      profile: xsFinal.map(function (x, i) { return { dist: x, ele: smooth[i] }; }),
      total: total,
      sourceWarnings,
      warnings: warnings
    };
  }

  // 从重采样后的高程剖面自动切段：
  // 当「未来约 50 m 的平均坡度」与「本段平均坡度」差超过 2 个百分点时切段；合并短段/近似段
  function segmentFromProfile(xs, es, warnings) {
    const m = xs.length - 1;
    const g = [];
    for (let i = 0; i < m; i++) g.push((es[i + 1] - es[i]) / (xs[i + 1] - xs[i]));
    const bounds = [0], sums=[0];
    for(const grade of g)sums.push(sums.at(-1)+grade);
    const avg=(a,b)=>(sums[b]-sums[a])/(b-a);
    let start = 0;
    const minPrev = 3;   // 至少 30 m 才考虑切
    const look = 5;      // 往后看 50 m
    let i = 1;
    while (i < m) {
      if (i - start >= minPrev && i + look <= m) {
        // 高程平滑会把拐点拉成 ~40 m 的斜坡：比较时去掉两端各 4 个点
        var prev = i-start>=10?avg(start+4,i-4):avg(start,i);
        var next = avg(i,i+look);
        if (Math.abs(next - prev) >= 0.02 - 1e-6) {
          bounds.push(i);
          start = i;
          i = start + 1;
          continue;
        }
      }
      i++;
    }
    bounds.push(m);

    let segs = [];
    for (let k = 0; k < bounds.length - 1; k++) {
      const a = bounds[k], b = bounds[k + 1];
      const dist = xs[b] - xs[a];
      if (dist <= 0) continue;
      segs.push({ dist: dist, grade: (es[b] - es[a]) / dist });
    }
    if (segs.length === 0) {
      segs = [{ dist: xs[xs.length - 1] - xs[0], grade: 0 }];
    }

    function mergeAt(idx) {
      const a = segs[idx], b = segs[idx + 1];
      const dist = a.dist + b.dist;
      segs.splice(idx, 2, { dist: dist, grade: (a.grade * a.dist + b.grade * b.dist) / dist });
    }
    // 合并 <40 m 的短段
    while (segs.length > 1) {
      let idx = -1;
      for (let k = 0; k < segs.length; k++) if (segs[k].dist < 40) { idx = k; break; }
      if (idx < 0) break;
      mergeAt(idx < segs.length - 1 ? idx : idx - 1);
    }
    // 合并坡度差 < 1 个百分点的相邻段
    while (segs.length > 1) {
      let found = -1;
      for (let k = 0; k < segs.length - 1; k++) {
        if (Math.abs(segs[k].grade - segs[k + 1].grade) < 0.01) { found = k; break; }
      }
      if (found < 0) break;
      mergeAt(found);
    }
    // 最多 12 段：合并坡度最接近的相邻段
    const merged=segs.length>12;
    while (segs.length > 12) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < segs.length - 1; k++) {
        const dd = Math.abs(segs[k].grade - segs[k + 1].grade);
        if (dd < bd) { bd = dd; best = k; }
      }
      mergeAt(best);
    }
    if (warnings && merged) warnings.push('已自动合并成 12 个功率段，保留段内高程，可在编辑分段中调整');
    return segs.map(function (s) {
      return { dist: Math.round(s.dist * 100) / 100, grade: Math.round(s.grade * 10000) / 10000 };
    });
  }

  function profileIndex(points,x) {
    let a=0,b=points.length-1;
    while(a+1<b){
      const mid=(a+b)>>1;
      if(points[mid].dist<=x)a=mid;else b=mid;
    }
    return a;
  }
  function elevationAt(points,x) {
    const i=profileIndex(points,x),a=points[i],b=points[i+1];
    return a.ele+(b.ele-a.ele)*clamp((x-a.dist)/(b.dist-a.dist),0,1);
  }
  function sectionStats(points,start,end){
    const lo=elevationAt(points,start),hi=elevationAt(points,end);
    let z=lo,gain=0;
    for(let i=profileIndex(points,start)+1;i<points.length&&points[i].dist<end;i++){
      gain+=Math.max(0,points[i].ele-z);z=points[i].ele;
    }
    gain+=Math.max(0,hi-z);
    return {start,end,dist:end-start,grade:(hi-lo)/(end-start),gain,rise:hi-lo};
  }
  function cropProfile(source,start,end){
    const pts=source.profile,total=source.total;
    if(!(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end<=total+1e-6&&end-start>=Math.min(10,total)-1e-7))throw Error('请选择有效区间，通常至少 10 m。');
    if(start===0&&end===total)return source;
    // Preserve all interior vertices so climbing and grade match the preview.
    const distance=end-start, xs=[0],zs=[elevationAt(pts,start)];
    for(let i=profileIndex(pts,start)+1;i<pts.length&&pts[i].dist<end-1e-6;i++){
      if(pts[i].dist>start+1e-6){xs.push(pts[i].dist-start);zs.push(pts[i].ele)}
    }
    xs.push(distance);zs.push(elevationAt(pts,end));
    const warnings=(source.sourceWarnings||[]).slice();
    const segs=segmentFromProfile(xs,zs,warnings);
    let i=0;
    for(let j=0;j<segs.length;j++){
      const seg=segs[j],a=i,until=xs[i]+seg.dist;
      seg.cells=[];
      while(i+1<xs.length&&(j===segs.length-1||xs[i+1]<=until+.01)){
        const dx=xs[i+1]-xs[i];
        seg.cells.push({dx,grade:(zs[i+1]-zs[i])/dx});i++;
      }
      seg.dist=xs[i]-xs[a];seg.grade=(zs[i]-zs[a])/seg.dist;
    }
    return {ok:true,route:segs,total:distance,profile:xs.map((dist,k)=>({dist,ele:zs[k]})),warnings,sourceWarnings:source.sourceWarnings};
  }
  // Find sustained uphill stretches; bridge short flat spots and shallow dips.
  function findClimbs(points){
    const climbs=[];let foot=null,peak=null;
    function close(){
      if(foot!==null&&peak>foot){
        // The smoothing window spreads a sharp change onto the adjacent flat.
        // Centre the transition at half the local grade, within 30 m only.
        let lo=foot,hi=peak;
        const slope=i=>(points[i+1].ele-points[i].ele)/(points[i+1].dist-points[i].dist);
        if(peak-foot>=10){
          const entry=(points[foot+7].ele-points[foot+3].ele)/(points[foot+7].dist-points[foot+3].dist);
          const exit=(points[peak-3].ele-points[peak-7].ele)/(points[peak-3].dist-points[peak-7].dist);
          if(foot>0&&Math.abs(slope(foot-1))<.006)while(lo<foot+3&&slope(lo)<entry*.5)lo++;
          if(peak+1<points.length&&Math.abs(slope(peak))<.006)while(hi>peak-3&&slope(hi-1)<exit*.5)hi--;
        }
        const s=sectionStats(points,points[lo].dist,points[hi].dist);
        if(s.dist>=200&&s.rise>=12&&s.grade>=.02-1e-7)climbs.push(s);
      }
      foot=peak=null;
    }
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[Math.min(i+8,points.length-1)];
      if(foot===null){
        if(b.dist-a.dist<40||(b.ele-a.ele)/(b.dist-a.dist)<.015)continue;
        foot=i;
        // Trim level run-in before a rising shoulder.
        while(foot<i+7&&foot+1<points.length&&points[foot+1].ele-points[foot].ele<.06)foot++;
        peak=foot;
      }
      if(i<foot)continue;
      if(a.ele>points[peak].ele)peak=i;
      const gap=a.dist-points[peak].dist;
      if((gap>=60&&points[peak].ele-a.ele>=6)||gap>=220)close();
      else if(i-foot>22&&a.ele-points[i-22].ele<1.1&&peak>=i-5){
        peak=Math.max(foot,i-22);close();
      }
    }
    close();
    return climbs.sort((a,b)=>b.rise-a.rise||b.dist-a.dist);
  }


  // ---------------- 仿真 ----------------

  function cleanRoute(route) {
    const out = [];
    for (const s of route || []) {
      const dist = Number(s && s.dist), grade = Number(s && s.grade);
      if (Number.isFinite(dist) && dist > 0 && Number.isFinite(grade) && Math.abs(grade) < 2) {
        const item = {dist, grade};
        if (s.cells && s.cells.length) item.cells = s.cells;
        out.push(item);
      }
    }
    return out;
  }

  function buildGrid(route, step) {
    const steps = [];
    for (let si = 0; si < route.length; si++) {
      const s = route[si];
      if (s.cells) {
        for (const cell of s.cells) steps.push({dx:cell.dx, grade:cell.grade, seg:si});
        continue;
      }
      const n = Math.max(1, Math.round(s.dist / step));
      const dx = s.dist / n;
      for (let k = 0; k < n; k++) steps.push({ dx: dx, grade: s.grade, seg: si });
    }
    return steps;
  }

  // 单步动能递推：在区间平均速度 vAvg 上用二分求根（g(vAvg)=0 单调递减，必有唯一根）
  function solveStep(vIn, dx, grade, P, p, vmax, draft) {
    const root = Math.sqrt(1 + grade * grade);
    const sinT = grade / root;
    const cosT = 1 / root;
    const ds = dx / cosT;
    const Fg = p.mass * G * (sinT + p.crr * cosT);
    const v = vIn;
    const fromRest = v === 0;
    const K0 = 0.5 * p.mass * v * v;

    function stepCalc(vAvg) {
      const rel = vAvg + p.wind;
      const Fa = 0.5 * p.rho * p.cda * rel * Math.abs(rel) * (rel>0 ? 1-draft : 1);
      const dt = ds / vAvg;
      const Knew = K0 + p.eff * P * dt - (Fg + Fa) * ds;
      const vOut = Knew > 0 ? Math.sqrt(2 * Knew / p.mass) : 0;
      return { vOut: vOut, Knew: Knew };
    }
    function g(vAvg) {
      // g 随 vAvg 严格递减：vAvg→0 时 +∞，vAvg→∞ 时 <0
      const c = stepCalc(vAvg);
      return 0.5 * (v + c.vOut) - vAvg;
    }

    let lo = 1e-6;
    if (!(g(lo) > 0)) return { stopped: true };
    let hi = Math.max(v * 2, 1);
    let guard = 0;
    while (g(hi) > 0 && hi < 1e6 && guard++ < 200) hi *= 2;
    if (!(g(hi) <= 0)) return { nan: true };
    for (let it = 0; it < 100; it++) {
      const mid = 0.5 * (lo + hi);
      if (g(mid) > 0) lo = mid; else hi = mid;
      if (hi - lo < 1e-12 * Math.max(1, hi)) break;
    }
    const vAvg = 0.5 * (lo + hi);
    const c = stepCalc(vAvg);
    if (!(c.Knew > 0) || !Number.isFinite(c.vOut)) return { stopped: true };
    let vOut = c.vOut;
    let braked = false;
    if (vOut > vmax) { vOut = vmax; braked = true; }
    const dtUsed = ds / (0.5 * (v + vOut));
    if (!(dtUsed > 0) || !Number.isFinite(dtUsed)) return { nan: true };
    return { stopped: false, vIn: v, vOut: vOut, dt: dtUsed, braked: braked, fromRest: fromRest };
  }

  // powers：数字（全程恒功率）或按控制段的数组
  function simulate(route, params, powers) {
    const p = Object.assign(defaultParams(), params || {});
    const segs = cleanRoute(route);
    const res = {
      ok: false, time: NaN, distance: 0, wbalEnd: NaN, wbalMin: NaN,
      reserveAbs: NaN, avgSpeedKmh: NaN, maxPower: 0,
      stopped: false, reserveExceeded: false, nan: false, speedLimitHits: 0,
      segments: [], trace: [], messages: [],recovered:0,spent:0,overdrawn:false
    };
    if (!segs.length) { res.messages.push('没有有效赛段'); return res; }
    const need = ['mass', 'cda', 'crr', 'eff', 'rho', 'wind', 'v0', 'pmax', 'cp', 'wPrime', 'reserve', 'speedLimit'];
    for (const k of need) {
      if (!Number.isFinite(p[k])) { res.nan = true; res.messages.push('参数无效：' + k); return res; }
    }
    if (!(p.mass > 0) || !(p.wPrime > 0)) { res.nan = true; res.messages.push('参数无效：质量/W′ 必须大于 0'); return res; }

    const step = p.step > 0 ? p.step : 10;
    const grid = buildGrid(segs, step);
    const perSeg = Array.isArray(powers) ? powers : null;
    const constP = typeof powers === 'number' ? powers : null;

    let v = Math.max(0, p.v0);
    let wbal = p.wPrime;
    let wbalMin = wbal;
    let t = 0, d = 0;
    const reserveAbs = p.wPrime * clamp(p.reserve, 0, 0.99);
    const vmax = p.speedLimit > 0 ? p.speedLimit / 3.6 : Infinity;

    let curSeg = -1;
    let acc = null;
    function flush() { if (acc) { res.segments.push(acc); acc = null; } }

    for (let gi = 0; gi < grid.length; gi++) {
      const g = grid[gi];
      let P = perSeg ? Number(perSeg[g.seg]) : constP;
      if (!Number.isFinite(P)) { res.nan = true; res.messages.push('功率无效'); break; }
      P = Math.max(0, P);

      if (g.seg !== curSeg) {
        if (acc) { acc.tOut = t; acc.vOut = v; acc.wbalEnd = wbal; }
        flush();
        curSeg = g.seg;
        acc = {
          index: g.seg, dist: 0, grade: segs[g.seg].grade, power: P,
          tIn: t, tOut: NaN, time: 0, vIn: v, vOut: NaN,
          wbalStart: wbal, wbalEnd: NaN, wbalMin: wbal,
          maxSpeed: v, speedLimitHits: 0,recovered:0,spent:0
        };
      }
      acc.power = P;

      const st = solveStep(v, g.dx, g.grade, P, p, vmax, draftAt(p,g.seg));
      if (st.nan) { res.nan = true; res.messages.push('计算出现非数字（NaN）'); break; }
      if (st.stopped) { res.stopped = true; break; }

      const dt = st.dt;
      v = st.vOut;
      t += dt;
      d += g.dx;
      acc.dist += g.dx;
      acc.time += dt;
      acc.maxSpeed = Math.max(acc.maxSpeed, v);
      acc.wbalMin = Math.min(acc.wbalMin, wbal);
      if (st.braked) { acc.speedLimitHits++; res.speedLimitHits++; }

      const before=wbal;
      wbal=balance(wbal,P,dt,p);
      if(wbal>before){acc.recovered+=wbal-before;res.recovered+=wbal-before}
      else {acc.spent+=before-wbal;res.spent+=before-wbal}
      if (wbal < wbalMin) wbalMin = wbal;
      if (acc.wbalMin > wbal) acc.wbalMin = wbal;
      if (wbal < -1e-6) res.overdrawn=true;
      if (P > res.maxPower) res.maxPower = P;

      res.trace.push({ d: d, t: t, v: v, w: wbal, p: P, seg: g.seg, braked:st.braked });
    }
    if (acc) {
      acc.tOut = t; acc.vOut = v; acc.wbalEnd = wbal;
      acc.wbalMin = Math.min(acc.wbalMin, wbal);
      flush();
    }

    res.time = t;
    res.distance = d;
    res.wbalEnd = wbal;
    res.wbalMin = wbalMin;
    res.reserveAbs = reserveAbs;
    res.avgSpeedKmh = t > 0 ? d / t * 3.6 : NaN;
    res.reserveExceeded=wbal < reserveAbs-1e-6;
    res.ok = !res.stopped && !res.nan && !res.overdrawn && !res.reserveExceeded && Number.isFinite(t) && t > 0;
    if(res.overdrawn)res.messages.push('途中 W′ 透支');
    if (res.stopped) res.messages.push('中途停车（功率不足以维持速度）');
    if (res.reserveExceeded) res.messages.push('终点 W′ 低于设定储备');
    return res;
  }

  function draftAt(p,i) {
    return clamp(Number(p.drafts?.[i])||0,0,0.8);
  }

  // Integrate only the final traces. Each field except time is signed work in J.
  function budget(route, params, ride) {
    const p=Object.assign(defaultParams(),params);
    const grid=buildGrid(route,p.step);
    const empty=()=>({time:0,input:0,gravity:0,air:0,rolling:0,drive:0,kinetic:0,brake:0,saved:0});
    const total=empty(), parts=route.map(empty);
    let t=0, v=p.v0;
    ride.trace.forEach((point,i)=>{
      const {dx,grade,seg}=grid[i], dt=point.t-t, input=point.p*dt;
      const ds=dx*Math.hypot(1,grade), rel=ds/dt+p.wind;
      const solo=0.5*p.rho*p.cda*rel*Math.abs(rel)*ds;
      const saved=solo>0?solo*draftAt(p,seg):0;
      const air=solo-saved, gravity=p.mass*G*dx*grade, rolling=p.mass*G*dx*p.crr;
      const kinetic=p.mass*(point.v*point.v-v*v)/2, drive=input*(1-p.eff);
      const brake=point.braked?Math.max(0,input-drive-gravity-air-rolling-kinetic):0;
      const a=parts[seg];
      a.time+=dt;a.input+=input;a.gravity+=gravity;a.air+=air;a.rolling+=rolling;
      a.drive+=drive;a.kinetic+=kinetic;a.brake+=brake;a.saved+=saved;
      t=point.t;v=point.v;
    });
    for(const a of parts)for(const key of Object.keys(total))total[key]+=a[key];
    return {total,parts};
  }

  // ---------------- 策略 ----------------

  // 恒功率方案：先找满足储备的最高恒功率（二分）
  function findConstantPower(route, params) {
    const p = Object.assign(defaultParams(), params || {});
    const pmax = p.pmax;
    const cp = Math.min(p.cp, pmax);
    function test(P) { return simulate(route, p, P); }
    const rCp = test(cp);
    if (rCp.ok) {
      const rMax = test(pmax);
      if (rMax.ok) return { ok: true, power: pmax, result: rMax };
      let lo = cp, hi = pmax, rLo = rCp;
      for (let it = 0; it < 40; it++) {
        const mid = 0.5 * (lo + hi);
        const rm = test(mid);
        if (rm.ok) { lo = mid; rLo = rm; } else hi = mid;
      }
      return { ok: true, power: lo, result: rLo };
    }
    // CP 都不行（通常是陡坡爬不动）→ 往上扫，找到可行功率再往上二分
    let p0 = null, r0 = null;
    const N = 100;
    for (let i = 1; i <= N; i++) {
      const cand = cp + (pmax - cp) * i / N;
      const rc = test(cand);
      if (rc.ok) { p0 = cand; r0 = rc; break; }
    }
    if (p0 === null) return { ok: false, power: NaN, result: rCp };
    const rMax = test(pmax);
    if (rMax.ok) return { ok: true, power: pmax, result: rMax };
    let lo = p0, hi = pmax, rLo = r0;
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi);
      const rm = test(mid);
      if (rm.ok) { lo = mid; rLo = rm; } else hi = mid;
    }
    return { ok: true, power: lo, result: rLo };
  }

  // 智能分配：每段功率 P_i = clamp(基线_i + k_i·Δ, 0, Pmax)
  //  当前模型在 CP 以内不扣 W′，因此缓下坡也从 CP 起算，限速时尝试减功率。
  //  Δ 用「扫描 + 二分」匹配 W′ 储备预算；k 用分段局部搜索（近似优化）
  function legacyOptimize(route, params) {
    const p = Object.assign(defaultParams(), params || {});
    const segs = cleanRoute(route);
    const n = segs.length;
    if (!n) return { ok: false, error: '没有有效赛段' };
    const pmax = p.pmax;
    const cp = Math.min(p.cp, pmax);
    const basePow = segs.map(() => cp);
    let k = segs.map(function (s) {
      if (s.grade < -0.005) return 0.2;
      return 1 + 4 * Math.min(1, Math.max(0, s.grade) / 0.10);
    });

    function powersFor(kv, delta) {
      return kv.map(function (ki, i) { return clamp(basePow[i] + ki * delta, 0, pmax); });
    }

    function bestDelta(kv) {
      let dCap = 0;
      for (let i = 0; i < n; i++) {
        if (kv[i] > 1e-9) dCap = Math.max(dCap, (pmax - basePow[i]) / kv[i]);
      }
      if (!(dCap > 0)) {
        const r0 = simulate(segs, p, powersFor(kv, 0));
        return r0.ok ? { delta: 0, result: r0 } : null;
      }
      const M = 14;
      const samples = [];
      let best = null, bestJ = -1;
      for (let j = 0; j <= M; j++) {
        const dd = dCap * j / M;
        const r = simulate(segs, p, powersFor(kv, dd));
        samples.push({ delta: dd, result: r });
        if (r.ok && (!best || r.time < best.result.time - 1e-9)) { best = samples[j]; bestJ = j; }
      }
      if (!best) return null;
      // 往更大的 Δ 精细二分（找到预算能撑住的最高 Δ）
      let lo = best.delta;
      let hi = bestJ < M ? samples[bestJ + 1].delta : dCap;
      let rLo = best.result;
      if (bestJ === M) return { delta: lo, result: rLo };
      for (let it = 0; it < 18; it++) {
        const mid = 0.5 * (lo + hi);
        const rm = simulate(segs, p, powersFor(kv, mid));
        if (rm.ok) { lo = mid; rLo = rm; } else hi = mid;
      }
      return { delta: lo, result: rLo };
    }

    let best = bestDelta(k);
    if (!best) return { ok: false, error: '未找到可行的功率分配' };

    const steps = [0.5, 0.25, 0.1];
    for (const stp of steps) {
      for (let i = 0; i < n; i++) {
        const mults = [1 + stp, 1 - stp];
        for (const mult of mults) {
          const trial = k.slice();
          const nv = trial[i] * mult;
          if (!(nv >= 0.02) || nv > 60) continue;
          trial[i] = nv;
          const tb = bestDelta(trial);
          if (tb && tb.result.time < best.result.time - 1e-7) {
            k = trial;
            best = tb;
          }
        }
      }
    }
    let powers = powersFor(k, best.delta);
    // If a descent is speed-limited, pick the least tested power that
    // preserves time and the required reserve across the whole route.
    for (let i = 0; i < n; i++) {
      if (segs[i].grade >= 0 || !best.result.segments[i].speedLimitHits) continue;
      for (const power of [0, cp/2, cp]) {
        if (power >= powers[i]) break;
        const trial = powers.slice();
        trial[i] = power;
        const ride = simulate(segs, p, trial);
        if (ride.ok && ride.time <= best.result.time + 1e-8) {
          powers = trial;
          best.result = ride;
          break;
        }
      }
    }
    return {
      ok: true, powers: powers, weights: k, delta: best.delta, result: best.result,
      note: '分段局部搜索近似优化，不保证全局最优'
    };
  }

  // DP uses fixed entry speeds only to screen candidates. Never report its
  // estimated times: replay full power vectors with continuous speed below.
  function optimize(route,params,constant){
    const p=Object.assign(defaultParams(),params||{}),segs=cleanRoute(route),n=segs.length;
    if(!n)return {ok:false,error:'没有有效赛段'};
    const c=constant||findConstantPower(segs,p);
    if(!c.ok)return legacyOptimize(segs,p);
    const cp=Math.min(p.cp,p.pmax),cap=p.wPrime,goal=cap*clamp(p.reserve,0,.99);
    const bins=220,total=c.result.distance;
    const constantP=segs.map(()=>c.power);
    const small=total<=6000&&n<=4;
    let seed={ok:true,powers:constantP,result:c.result};
    if(small&&n>1){
      const old=legacyOptimize(segs,{...p,recovery:false});
      if(old.ok&&old.result.time<seed.result.time)seed=old;
    }
    if(n===1||p.pmax<=p.cp)return seed;
    const sets=segs.map((s,i)=>{
      const entry=c.result.segments[i],list=new Set([cp,c.power,p.pmax,seed.powers[i]]);
      // Spacing relative to the work capacity, as well as the power cap,
      // keeps candidates useful even for very long or very short climbs.
      for(let j=1;j<=24;j++){
        list.add(cp+(p.pmax-cp)*j/24);
        list.add(Math.min(p.pmax,cp+cap*j/(entry.time*20)));
      }
      if(i>0)for(const f of [0,.2,.4,.55,.7,.8,.88,.94,.97,.99])list.add(cp*f);
      const opt={...p,v0:entry.vIn,drafts:[draftAt(p,i)],reserve:0,recovery:false};
      const bank=[];
      for(const power of list){
        const probe=simulate([s],opt,power);
        if(probe.ok)bank.push({power,time:probe.time});
      }
      return bank;
    });
    function search(recovery){
      const opt={...p,recovery};
      let front=[{time:0,w:cap,path:[]}];
      for(let i=0;i<n;i++){
        const slots=[];
        for(const prev of front)for(const a of sets[i]){
          if(a.power<cp&&(!recovery||prev.w>=cap-.001)&&!c.result.segments[i].speedLimitHits)continue;
          const w=balance(prev.w,a.power,a.time,opt);
          if(w< -1e-6||(i===n-1&&w<goal-1e-6))continue;
          const key=Math.round(w/cap*bins),time=prev.time+a.time;
          if(!slots[key]||time<slots[key].time)slots[key]={time,w,prev,power:a.power};
        }
        front=slots.filter(Boolean);
        if(!front.length)return null;
      }
      let end=front.reduce((a,b)=>a.time<=b.time?a:b),powers=[];
      while(end.prev){powers.push(end.power);end=end.prev}
      return powers.reverse();
    }
    // Maximize feasible above-CP effort. A trial that goes below zero at ANY
    // earlier point is rejected even if a later descent replenishes W′.
    function tune(vector,opt,only=-1){
      if(!vector)return;
      let lo=0,hi=1,hit=null;
      function test(scale){
        const powers=vector.map((x,i)=>x>cp&&(only<0||only===i)?Math.min(p.pmax,cp+(x-cp)*scale):x);
        const r=simulate(segs,opt,powers);
        if(!r.ok)return false;
        if(!hit||r.time<hit.result.time)hit={powers,result:r,ok:true};
        return true;
      }
      if(test(1)){
        lo=1;
        if(hit.result.wbalEnd-goal<.5||!vector.some((x,i)=>x>cp&&x<p.pmax&&(only<0||i===only)))return hit;
        hi=1.5;
        while(hi<8&&test(hi)){lo=hi;hi*=1.8}
      }
      for(let k=0;k<15;k++){
        const mid=(lo+hi)/2;
        if(test(mid))lo=mid;else hi=mid;
      }
      return hit;
    }
    function improve(x){
      if(x&&x.ok&&x.result.time<seed.result.time-1e-5)seed=x;
    }
    const no={...p,recovery:false};
    improve(tune(search(false),no));
    const baseline=seed;
    if(p.recovery){
      // An off-mode plan stays feasible with recovery. Replay also assigns
      // correct balance to coasting sections of the reference plan.
      seed={ok:true,powers:baseline.powers,result:simulate(segs,p,baseline.powers)};
      improve(tune(search(true),p));
      improve(tune(baseline.powers,p));
      // Test individual recovery intervals even if the quantized DP discarded
      // them, then reinvest any slack in the hills either side of the interval.
      if(total<=24000){
        const choices=segs.map((s,i)=>i).filter(i=>i>0&&
          (segs[i].grade<=0||segs[i].grade<segs[i-1].grade-.02))
          .sort((a,b)=>segs[a].grade-segs[b].grade).slice(0,total<8000?4:2);
        for(const i of choices){
          const prev=seed.powers.slice();
          for(const factor of [0,.45,.75,.92]){
            const vec=prev.slice();vec[i]=cp*factor;
            improve(tune(vec,p));
          }
        }
      }
      if(seed.result.recovered>1&&seed.result.wbalEnd>goal+1){
        const order=segs.map((s,i)=>i).sort((a,b)=>segs[b].grade-segs[a].grade);
        for(const i of order.slice(0,3)){
          if(seed.powers[i]>cp)improve(tune(seed.powers,p,i));
        }
      }
    }
    return {...seed,withoutRecovery:{powers:baseline.powers,time:baseline.result.time},
      note:'分段功率与 W′ 余额动态规划，逐步回放复核，近似优化'};
  }


  // 完整分析：恒功率 + 智能分配
  function analyze(route, params) {
    const p = Object.assign(defaultParams(), params || {});
    const segs = cleanRoute(route);
    const out = {
      ok: false, route: segs, params: p,
      constant: null, smart: null, recommended: null, messages: []
    };
    if (!segs.length) { out.messages.push('没有有效赛段'); return out; }
    const c = findConstantPower(segs, p);
    out.constant = c;
    let s = null;
    try {
      s = optimize(segs, p, c);
    } catch (err) {
      s = { ok: false, error: String((err && err.message) || err) };
    }
    if (c.ok && (!s.ok || c.result.time < s.result.time)) {
      s = {ok:true, powers:segs.map(() => c.power), result:c.result,
        note:'本次搜索未得到更快的方案，采用恒功率'};
    }
    out.smart = s;
    if (s && s.ok && c.ok) {
      out.smartFaster = s.result.time < c.result.time - 1e-6;
      out.recommended = out.smartFaster ? 'smart' : 'constant';
    } else if (c.ok) {
      out.smartFaster = false;
      out.recommended = 'constant';
    } else if (s && s.ok) {
      out.smartFaster = false;
      out.recommended = 'smart';
    }
    out.ok = out.recommended !== null;
    if (c.ok) c.result.budget=budget(segs,p,c.result);
    if (s.ok && s.result!==c.result) s.result.budget=budget(segs,p,s.result);
    return out;
  }

  return {
    positions, surfaces, tires, estimate, budget, density, reduction, steady,
    bikes, kits, climbResistance, checkClimb,
    defaultParams: defaultParams, balance,
    haversine: haversine,
    parseGPX: parseGPX,
    routeFromPoints, findClimbs, cropProfile, sectionStats, elevationAt,
    segmentFromProfile: segmentFromProfile,
    cleanRoute: cleanRoute,
    buildGrid: buildGrid,
    deduction: deduction,
    simulate: simulate,
    findConstantPower: findConstantPower,
    optimize: optimize,
    analyze: analyze
  };
});


