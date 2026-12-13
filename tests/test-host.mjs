import { build } from "esbuild";
export function testHost() {
  return build({
    stdin: {
      contents: `
 import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge'
 window.launch=async(html,entry,chat)=>{
 const f=document.querySelector('iframe')
 const caps={serverTools:{},openLinks:{},...(chat?{message:{},updateModelContext:{}}:{})}
 const bridge=window.bridge=new AppBridge(null,{name:'test',version:'1'},caps,{hostContext:{theme:'dark'}})
 bridge.onopenlink=window.launchURL
 bridge.oncalltool=params=>window.rpc(params)
 bridge.oninitialized=async()=>{await bridge.sendToolInput({arguments:{}});await bridge.sendToolResult(entry)}
 bridge.onmessage=async (p,extra)=>{window.sent={...p,_meta:extra._meta};return {}}
 bridge.onupdatemodelcontext=async p=>{window.attached=p;return {}}
 await bridge.connect(new PostMessageTransport(f.contentWindow,f.contentWindow))
 f.srcdoc=html
 }`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
  });
}
