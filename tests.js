/* 验收测试（Node 直接跑）：node tests.js
 * 对应群聊里 Codex 给的 5 条验收标准
 */
const E = require('./engine.js');
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' — ' + detail : '')); }
}
function baseParams(over) {
  return Object.assign(E.defaultParams(), {
    mass: 80, cda: 0.32, crr: 0.004, eff: 0.97, rho: 1.225, wind: 0, v0: 0,
    pmax: 500, cp: 250, wPrime: 15000, reserve: 0.10, speedLimit: 65, step: 10
  }, over || {});
}

console.log('\n① 同坡分段 vs 整段：恒功率时间差 < 0.2%');
{
  const p = baseParams();
  const whole = [{ dist: 3000, grade: 0.04 }];
  const split = [{ dist: 800, grade: 0.04 }, { dist: 1200, grade: 0.04 }, { dist: 1000, grade: 0.04 }];
  const r1 = E.simulate(whole, p, 250);
  const r2 = E.simulate(split, p, 250);
  const rel = Math.abs(r1.time - r2.time) / r1.time * 100;
  check('时间差 < 0.2%', rel < 0.2, '整段 ' + r1.time.toFixed(3) + ' s vs 分段 ' + r2.time.toFixed(3) + ' s，差 ' + rel.toFixed(4) + '%');
}

console.log('\n② W′ 扣除：CP 250W、350W 骑 100s 扣 10 kJ，消耗和恢复分开核算');
{
  const d1 = E.deduction(350, 250, 100);
  const d2 = E.deduction(200, 250, 100);
  check('350W×100s 扣 10 kJ', Math.abs(d1 - 10000) < 1e-9, d1 + ' J');
  check('200W×100s 不消耗 W′', d2 === 0, d2 + ' J');
  const p = baseParams({ cp: 250, wPrime: 15000, reserve: 0 });
  const r = E.simulate([{ dist: 2000, grade: 0 }], p, 350);
  const expect = 15000 - 100 * r.time;
  check('仿真内扣除 = (P−CP)·t', Math.abs(r.wbalEnd - expect) < 1e-6, '余额 ' + (r.wbalEnd / 1000).toFixed(3) + ' kJ，用时 ' + r.time.toFixed(2) + ' s');
  const rLow = E.simulate([{ dist: 2000, grade: 0 }], p, 200);
  check('满容量时低于 CP 余额不变', Math.abs(rLow.wbalEnd - 15000) < 1e-9, '余额 ' + (rLow.wbalEnd / 1000).toFixed(3) + ' kJ');
}

console.log('\n③ 2 km 2% + 1 km 9%：智能 ≤ 恒功率，末余额 ≥ 1.5 kJ');
{
  const p = baseParams({ mass: 80, cp: 250, wPrime: 15000, reserve: 0.10, pmax: 500 });
  const route = [{ dist: 2000, grade: 0.02 }, { dist: 1000, grade: 0.09 }];
  const out = E.analyze(route, p);
  const c = out.constant, s = out.smart;
  check('恒功率方案可行', c && c.ok, c && c.ok ? '恒功率 ' + c.power.toFixed(1) + ' W，用时 ' + c.result.time.toFixed(2) + ' s，末余额 ' + (c.result.wbalEnd / 1000).toFixed(3) + ' kJ' : '不可行');
  check('智能分配可行', s && s.ok, s && s.ok ? '用时 ' + s.result.time.toFixed(2) + ' s，末余额 ' + (s.result.wbalEnd / 1000).toFixed(3) + ' kJ，功率 ' + s.powers.map(x => x.toFixed(1)).join(' / ') + ' W' : (s && s.error));
  check('智能用时 ≤ 恒功率', s.ok && c.ok && s.result.time <= c.result.time + 1e-6, '智能 ' + s.result.time.toFixed(2) + ' s vs 恒功率 ' + c.result.time.toFixed(2) + ' s，快 ' + (c.result.time - s.result.time).toFixed(2) + ' s');
  check('末余额 ≥ 1.5 kJ', s.ok && s.result.wbalEnd >= 1500 - 1e-6, (s.result.wbalEnd / 1000).toFixed(3) + ' kJ');
  if (s.ok) {
    console.log('     分配报告：');
    s.result.segments.forEach((sg, i) => {
      console.log('       第 ' + (i + 1) + ' 段 坡度 ' + (sg.grade * 100).toFixed(1) + '%，' + sg.dist.toFixed(0) + ' m，功率 ' + sg.power.toFixed(1) + ' W，用时 ' + sg.time.toFixed(2) + ' s，末余额 ' + (sg.wbalEnd / 1000).toFixed(3) + ' kJ');
    });
  }
}

console.log('\n④ 缺高程、重复点、零速停车：不能出 NaN');
{
  const gpx = `<?xml version="1.0"?><gpx><trk><trkseg>
<trkpt lat="32.000000" lon="120.000000"><ele>10</ele></trkpt>
<trkpt lat="32.000000" lon="120.000000"><ele>10</ele></trkpt>
<trkpt lat="32.000000" lon="120.000106"/>
<trkpt lat="32.000000" lon="120.000212"><ele>12</ele></trkpt>
<trkpt lat="32.000000" lon="120.000318"><ele>999</ele></trkpt>
<trkpt lat="32.000000" lon="120.000424"/>
<trkpt lat="32.000000" lon="120.000530"><ele>14</ele></trkpt>
</trkseg></trk></gpx>`;
  const pts = E.parseGPX(gpx);
  check('GPX 解析出点', pts.length === 7, pts.length + ' 个点');
  const prof = E.routeFromPoints(pts);
  check('生成路线无 NaN', prof.ok && prof.route.every(s => Number.isFinite(s.dist) && Number.isFinite(s.grade)), prof.ok ? (prof.route.map(s => s.dist.toFixed(0) + 'm@' + (s.grade * 100).toFixed(2) + '%').join(' + ')) : prof.error);
  console.log('     警告：' + (prof.warnings || []).join('；'));
  const p = baseParams();
  const r = E.simulate(prof.route, p, 250);
  check('补高程后的路线可仿真且无 NaN', r.ok && Number.isFinite(r.time) && Number.isFinite(r.wbalEnd), r.ok ? '用时 ' + r.time.toFixed(2) + ' s' : r.messages.join('；'));
  // 零速停车：平路 0W 从静止出发
  const stopped = E.simulate([{ dist: 1000, grade: 0 }], baseParams(), 0);
  const noNaN = Number.isFinite(stopped.time) && Number.isFinite(stopped.wbalEnd) && Number.isFinite(stopped.wbalMin) && !stopped.nan;
  check('零速停车标记 stopped 且无 NaN', stopped.stopped === true && stopped.ok === false && noNaN, 'stopped=' + stopped.stopped + '，time=' + stopped.time);
  // 完全无高程
  const noEle = E.parseGPX('<gpx><trk><trkseg><trkpt lat="32" lon="120"/><trkpt lat="32" lon="120.001"/></trkseg></trk></gpx>');
  const prof2 = E.routeFromPoints(noEle);
  check('全部缺高程 → 按平路处理且无 NaN', prof2.ok && Number.isFinite(prof2.route[0].grade), prof2.ok ? '坡度 ' + (prof2.route[0].grade * 100).toFixed(2) + '%' : prof2.error);
  // 乱填参数
  const bad = E.simulate([{ dist: 1000, grade: 0 }], baseParams({ mass: NaN }), 250);
  check('参数 NaN 时报错不出 NaN 数字', bad.nan === true && bad.ok === false);
}

console.log('\n⑤ 离线单页 / 手填 + GPX 通道');
{
  const fs = require('fs');
  const path = require('path');
  const dir = __dirname;
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const ext = html.match(/(?:src|href)\s*=\s*["']https?:\/\//gi) || [];
  check('index.html 没有引用任何外部 URL', ext.length === 0, '外部引用 ' + ext.length + ' 个');
  check('index.html 引用本地 engine.js', /<script[^>]+src=["']engine\.js["']/.test(html));
  check('engine.js 存在', fs.existsSync(path.join(dir, 'engine.js')));
  // 手填 → analyze
  const p = baseParams();
  const manual = E.analyze([{ dist: 2000, grade: 0.02 }, { dist: 1000, grade: 0.09 }], p);
  check('手填分段通道可跑', manual.ok === true);
  // GPX 文件 → 路线 → analyze
  const gpxFile = path.join(dir, 'samples', '前缓后陡-3km.gpx');
  const prof = E.routeFromPoints(E.parseGPX(fs.readFileSync(gpxFile, 'utf8')));
  check('GPX 文件解析+自动分段', prof.ok && prof.route.length >= 2, prof.ok ? prof.route.map(s => s.dist.toFixed(0) + 'm@' + (s.grade * 100).toFixed(1) + '%').join(' + ') : prof.error);
  const gpxAna = E.analyze(prof.route, p);
  check('GPX 分段后能出两种方案', gpxAna.ok && gpxAna.constant.ok && gpxAna.smart.ok,
    gpxAna.ok ? '恒功率 ' + gpxAna.constant.result.time.toFixed(2) + ' s，智能 ' + gpxAna.smart.result.time.toFixed(2) + ' s' : '失败');
}

console.log('\n⑥ 骑手预估、细分高程与下坡配速');
{
  const e = (h=175,w=70,i=1,j=1,k=1) => E.estimate(h,w,i,j,k);
  check('默认档位复现原基准',e().cda===.32 && e().crr===.004);
  check('身高和体重分别影响风阻',e(185).cda>e().cda && e(175,65).cda<e().cda);
  check('人车档位调整风阻',E.positions.every((x,i)=>!i||e(175,70,i).cda<e(175,70,i-1).cda));
  check('路面和胎型独立调整滚阻',e(175,70,1,2,0).crr===.0051 && e(175,70,1,2).crr===.006);
  const road=[{dist:2000,grade:.02},{dist:1000,grade:.09}];
  const ride=(preset)=>E.simulate(road,baseParams(preset),260);
  check('估算值改变用时',ride(e()).time>ride(e(175,70,3)).time && ride(e()).time<ride(e(175,70,1,3)).time);
  const path = require('path'), fs = require('fs');
  for (const file of fs.readdirSync(path.join(__dirname,'samples')).filter(f=>f.endsWith('.gpx'))) {
    const prof=E.routeFromPoints(E.parseGPX(fs.readFileSync(path.join(__dirname,'samples',file),'utf8')));
    const grid=E.buildGrid(prof.route,10);
    const z=prof.profile.at(-1).ele-prof.profile[0].ele;
    check(file+' 细分坡度保留总距离和高差',grid.length===prof.profile.length-1 && Math.abs(grid.reduce((a,g)=>a+g.dx,0)-prof.total)<0.01 && Math.abs(grid.reduce((a,g)=>a+g.dx*g.grade,0)-z)<1e-6);
    const o=E.analyze(prof.route);
    check(file+' 预算可行且不慢于恒功率',o.smart.ok&&o.smart.result.time<=o.constant.result.time+1e-6&&o.smart.result.wbalEnd>=1499.999);
  }
  const cells=Array.from({length:100},(_,i)=>({dx:10,grade:i<50?.09:-.09}));
  const flat=E.simulate([{dist:1000,grade:0}],baseParams(),250);
  const hill=E.simulate([{dist:1000,grade:0,cells}],baseParams(),250);
  check('同均坡不同段内坡形产生不同模拟用时',hill.ok&&hill.time>flat.time+1);
  const rolling=E.analyze([.02,-.02,-.03,.04].map(grade=>({grade,dist:1000})));
  check('缓下坡不再被迫滑行',rolling.smart.result.time<rolling.constant.result.time && rolling.smart.powers[1]>200);
}
console.log('\n⑦ 功率守恒、跟风、定功率对照');
{
 const q={mass:73,crr:.005,cda:.4,alt:1240,wind:0,eff:.965,grade:.049,distance:30634,power:251};
 const solo=E.steady({...q,n:1,pos:1}),rear=E.steady({...q,n:2,pos:2});
 const split=r=>[r.gravity,r.air,r.rolling].map(Math.round).join('/');
 check('截图单飞时间和三项功率',Math.round(solo.time)===5665&&split(solo)==='196/35/20');
 check('截图双人时间和三项功率',Math.round(rear.time)===5363&&split(rear)==='207/22/21');
 check('领骑与跟骑者功率',Math.round(rear.riders[0])===269&&Math.round(rear.riders[1])===251);
 check('两人轮换平均减阻',Math.abs(E.reduction(2,1,true)-.235)<1e-7);
 const route=[{dist:1000,grade:.02},{dist:500,grade:.08}];
 const soloRide=E.simulate(route,{},250),paired=E.simulate(route,{drafts:[.45,0]},250);
 check('跟风仅影响所选段的空气阻力',paired.time<soloRide.time && E.budget(route,{drafts:[.45,0]},paired).parts[1].saved===0);
 const conserve=a=>Math.abs(a.input-a.gravity-a.air-a.drive-a.rolling-a.brake-a.kinetic)<.01;
 for(const p of [{},{wind:-15},{wind:3,drafts:[0,.45]},{speedLimit:22,v0:8}]){
   const test=[...route,{dist:800,grade:-.10}];
   const r=E.simulate(test,p,250),b=E.budget(test,p,r);
   check('各段和总做功守恒 '+JSON.stringify(p),r.ok&&conserve(b.total)&&b.parts.every(conserve)&&b.parts[2].gravity<0&&(!p.speedLimit||b.total.brake>0));
 }
}
console.log('\n⑧ 简易计算检查');
{
  const params={height:175,weight:66,bike:8,type:0,kit:1,road:1,
    power:285,distance:5000,seconds:1200,grade:.08,wind:0,alt:0};
  const inspect=changes=>E.checkClimb({...params,...changes});
  const a=inspect({});
  check('示例值与风阻占比',Math.round(a.total)===277 && a.airPct.toFixed(1)==='5.5' && a.status==='within');
  check('重力做功等于 mgh',Math.abs(a.gravity*1200-74*9.80665*a.gain)<.001);
  check('四项功率平衡',Math.abs(a.gravity+a.air+a.rolling+a.drive-a.total)<1e-8);
  check('按净高差和均坡计算一致',Math.abs(a.total-inspect({gain:a.gain}).total)<1e-6);
  const high=inspect({power:340}),low=inspect({power:200});
  check('读数仅用于比较，不能改变阻力或所需功率',a.total===high.total&&a.total===low.total&&high.cda===low.cda&&high.crr===a.crr);
  check('能识别范围外两种偏差方向',high.status==='high'&&low.status==='low');
  check('车型、装备及路面分别进入估算',inspect({type:3}).total>a.total && inspect({kit:3}).total<a.total && inspect({road:2}).total>a.total);
  check('风况与海拔影响空气阻力',inspect({wind:1}).air>a.air&&inspect({alt:1240}).air<a.air&&inspect({wind:-5}).air<0);
  check('风速波动扩大估算范围',inspect({windRange:2}).low<a.low && inspect({windRange:2}).high>a.high);
  check('花鼓模式排除传动损耗',inspect({hub:true}).drive===0&&Math.abs(inspect({hub:true}).total-.97*a.total)<1e-6);
  let invalid=0;
  for(const p of [{seconds:0},{gain:5001},{grade:-.05},{power:0}])try{inspect(p)}catch{invalid++}
  check('拒绝不合理的用时、高差、坡度与功率',invalid===4);
}
console.log('\n⑨ W′ 动态恢复和功率分配');
{
  const p=baseParams(),off={...p,recovery:false};
  const after=E.balance(5000,150,150,p);
  check('低于 CP 一个时间常数后，缺口等于原来的 1/e',Math.abs(after-(15000-10000/Math.E))<1e-7);
  check('功率越低、时间越长，恢复越多',after>E.balance(5000,200,150,p)&&after>E.balance(5000,150,70,p));
  check('等于 CP 不变，关闭后不回补，满仓不会继续增加',E.balance(5000,250,150,p)===5000&&E.balance(5000,0,150,off)===5000&&E.balance(15000,0,1e4,p)===15000);
  check('拆步保持相同恢复量',Math.abs(E.balance(E.balance(5000,150,50,p),150,100,p)-after)<1e-7);
  const route=[{dist:1500,grade:.07},{dist:2000,grade:-.07},{dist:1500,grade:.08}];
  const onPlan=E.analyze(route,p).smart,offPlan=E.analyze(route,off).smart;
  const r=onPlan.result,base=offPlan.result;
  check('恢复实际改变下坡及两侧爬坡功率',onPlan.powers[1]<p.cp&&onPlan.powers[1]<offPlan.powers[1]&&[0,2].every(i=>onPlan.powers[i]>offPlan.powers[i]),onPlan.powers.map(Math.round).join(' / ')+' W');
  check('同一双坡路线更快，比较值与单独关闭恢复一致',base.time-r.time>1&&Math.abs(onPlan.withoutRecovery.time-base.time)<1e-6,(base.time-r.time).toFixed(2)+' s');
  check('各点不透支且不超容量，终点储备独立约束',r.ok&&r.wbalMin<r.reserveAbs&&r.trace.every(q=>q.w>=-1e-6&&q.w<=p.wPrime+1e-6)&&r.wbalEnd>=r.reserveAbs-1e-6);
  check('逐段和全程收支一致，回补可再用',r.spent>p.wPrime&&r.recovered>1000&&base.recovered===0&&Math.abs(p.wPrime-r.spent+r.recovered-r.wbalEnd)<1e-6&&r.segments.every(s=>Math.abs(s.wbalStart+s.recovered-s.spent-s.wbalEnd)<1e-6));
  const replay=E.simulate(route,p,onPlan.powers);
  check('连续速度回放复现时间和余额',replay.ok&&replay.time===r.time&&replay.wbalEnd===r.wbalEnd&&replay.segments.every((s,i)=>!i||s.vIn===replay.segments[i-1].vOut));
  check('同一功率在关闭恢复后不可行',!E.simulate(route,off,onPlan.powers).ok);
  const debt=E.simulate(route,p,[320,0,250]);
  check('中途透支即使后续恢复也被拒绝',!debt.ok&&debt.overdrawn&&debt.wbalMin<0&&debt.wbalEnd>debt.reserveAbs);
  const limited=E.analyze(route,{...p,pmax:220}).smart;
  check('上限低于 CP 时全程不会凭空消耗或恢复',limited.ok&&limited.result.maxPower===220&&limited.result.recovered===0&&limited.result.spent===0);
  const high=E.analyze(route,{...p,reserve:.6,pmax:305,drafts:[0,.45,.45]}).smart;
  check('高储备、功率上限和分段跟风同时生效',high.ok&&high.result.wbalEnd>=9000-1e-6&&high.result.maxPower<=305&&high.result.budget.total.saved>0);
}
console.log('\n⑩ GPX 识别与选段');
{
  const path=require('path'),fs=require('fs'),file=path.join(__dirname,'samples','双坡恢复-全程.gpx');
  const raw=fs.readFileSync(file,'utf8'),source=E.routeFromPoints(E.parseGPX(raw));
  const climbs=E.findClimbs(source.profile);
  check('两段爬坡按净爬升排序，剔除平路和下坡',climbs.length===2&&climbs[0].rise>climbs[1].rise&&climbs.every((c,i)=>Math.abs(c.start-[4500,1000][i])<25&&Math.abs(c.end-[6000,2500][i])<25));
  check('全选保留原始分段',E.cropProfile(source,0,source.total)===source);
  const left=1002.63,right=5999.14;
  const part=E.cropProfile(source,left,right),grid=E.buildGrid(part.route,10),s=E.sectionStats(source.profile,left,right);
  check('任意米数截取，首尾插值并以选段为新起点',part.profile[0].dist===0&&part.profile.at(-1).dist===right-left&&Math.abs(grid.reduce((sum,g)=>sum+g.dx,0)-s.dist)<1e-6&&Math.abs(grid.reduce((sum,g)=>sum+g.dx*g.grade,0)-s.rise)<1e-6);
  check('预览爬升与重算爬升一致，细分点完整',grid.length===part.profile.length-1&&Math.abs(grid.reduce((sum,g)=>sum+Math.max(0,g.dx*g.grade),0)-s.gain)<1e-6);
  check('自动分段、恢复和选段重算连通',part.route.length>=3&&part.route.length<=12&&E.analyze(part.route).smart.result.recovered>1000);
  const again=E.cropProfile(source,climbs[1].start,climbs[1].end);
  check('原轨迹保留，支持重新截取另一段',Math.abs(again.total-1500)<25&&Math.abs(source.total-7000)<.01&&E.findClimbs(source.profile).length===2);
  let rejected=0;
  for(const [a,b] of [[-1,50],[40,15],[100,109],[0,8000],[NaN,20]])try{E.cropProfile(source,a,b)}catch{rejected++}
  check('拒绝越界、反向、过短和无效选段',rejected===5);
  const make=fn=>Array.from({length:101},(_,i)=>({dist:i*10,ele:fn(i)}));
  check('平路、下坡和小坡不误报',![i=>20,i=>100-i,i=>.01*i].some(fn=>E.findClimbs(make(fn)).length));
  check('短暂缓坡不会割裂长爬坡',E.findClimbs(make(i=>i<45?i:i<55?45:i-10)).length===1);
  const sparse=E.routeFromPoints([{lat:30,lon:120,ele:0},{lat:30.01,lon:120,ele:95},{lat:30.02,lon:120,ele:0}]);
  check('稀疏采样仍保留真实山顶',E.findClimbs(sparse.profile)[0]?.rise>90);
  const xml='<gpx><wpt lat="12" lon="25"/><g:trkpt lat="30" lon="120"><g:ele>50</g:ele></g:trkpt><g:trkpt lat="30.01" lon="120"><g:ele>150</g:ele></g:trkpt></gpx>';
  check('识别带命名空间的轨迹，排除孤立航点',E.parseGPX(xml).length===2&&E.parseGPX(xml)[1].ele===150);
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 不过 ===');
process.exit(fail ? 1 : 0);
