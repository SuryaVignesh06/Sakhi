import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync('electron/main.cjs','utf8');
const handlers={};
let calls=[];
let maximized=false;
const win={isDestroyed:()=>false,webContents:{id:1},minimize:()=>calls.push('minimize'),isMaximized:()=>maximized,maximize:()=>{maximized=true;},unmaximize:()=>{maximized=false;},close:()=>calls.push('close')};
vm.runInNewContext(source.slice(source.indexOf('// Only the main renderer'),source.indexOf('function createWindow(backendUp)')),{
  ipcMain:{on:(name,cb)=>handlers[name]=cb,handle:(name,cb)=>handlers[name]=cb},mainWindow:()=>win
});
handlers['window:control']({sender:{id:2}},'close');
assert.deepEqual(calls,[]);
handlers['window:control']({sender:{id:1}},'minimize');
handlers['window:control']({sender:{id:1}},'maximize');
assert.equal(handlers['window:state']({sender:{id:1}}),true);
handlers['window:control']({sender:{id:1}},'maximize');
assert.equal(maximized,false);
handlers['window:control']({sender:{id:1}},'close');
assert.deepEqual(calls,['minimize','close']);
const layoutSource=source.slice(source.indexOf('function publishWidgetLayout()'),source.indexOf('function savedWidgetPosition()'));
for(const h of ['left','center','right']) for(const v of ['top','bottom']) for(const origin of [0,-1280]) {
  let result;
  const a={x:origin,y:0,width:1280,height:720};
  const anchorX=origin+(h==='left'?8:h==='right'?1272:640),anchorY=v==='top'?300:420;
  const pos=[anchorX-(h==='left'?12:h==='right'?668:340),anchorY-(v==='top'?12:508)];
  vm.runInNewContext(layoutSource+'publishWidgetLayout();',{
    WIDGET_W:680,WIDGET_H:520,ISLAND_PAD:12,EDGE_GAP:8,widgetSide:{h,v},
    widget:{isDestroyed:()=>false,getPosition:()=>pos,webContents:{send:(_channel,value)=>{result=value;}}},
    screen:{getDisplayNearestPoint:()=>({workArea:a})}
  });
  assert.equal(result.height,412);
  assert.equal(result.width,656);
}
console.log('PASS: native window control authorization, minimize/maximize/restore/close dispatch, widget bounds on primary and negative-coordinate displays.');
