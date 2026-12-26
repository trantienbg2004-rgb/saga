import {WikiApiPause,checkWikiResponse} from '../wiki/source.mjs'
/**
 * Mathematical Pixel-Level Diagram, Dark-Chart, & Multi-Panel Collage Detector.
 *
 * Inspects decoded RGBA pixels (via pure-Node PNG zlib decoder or shared
 * headless Chromium <canvas> decoder for JPEG/WebP/PNG) to reject:
 * - White-background diagrams, schematics, charts, and cutouts
 * - Dark/solid-background scientific charts, spectra, and plots
 * - Multi-panel collages with full-span solid grid divider stripes
 * - Transparent PNG graphics / icons
 * - Flat-color illustrations / monochrome line drawings
 */
import fs from 'node:fs'
import zlib from 'node:zlib'
import {chromium} from '@playwright/test'

function paeth(a,b,c){
 const p=a+b-c
 const pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c)
 return pa<=pb&&pa<=pc?a:(pb<=pc?b:c)
}

/** Pure-Node decoder for non-interlaced 8-bit PNG buffers -> { width, height, rgba }. */
export function decodePngRgba(buffer){
 const buf=Buffer.isBuffer(buffer)?buffer:Buffer.from(buffer)
 const sig=Buffer.from([137,80,78,71,13,10,26,10])
 if(buf.length<33||!buf.subarray(0,8).equals(sig))return null
 let offset=8,width=0,height=0,bitDepth=0,colorType=0,interlace=0
 const idatChunks=[]
 while(offset+8<=buf.length){
  const len=buf.readUInt32BE(offset)
  const type=buf.toString('ascii',offset+4,offset+8)
  const data=buf.subarray(offset+8,offset+8+len)
  offset+=12+len
  if(type==='IHDR'){
   width=data.readUInt32BE(0);height=data.readUInt32BE(4)
   bitDepth=data[8];colorType=data[9];interlace=data[12]
   if(bitDepth!==8||interlace!==0||![0,2,4,6].includes(colorType))return null
  }else if(type==='IDAT'){
   idatChunks.push(data)
  }else if(type==='IEND'){
   break
  }
 }
 if(!width||!height||!idatChunks.length)return null
 const bpp=colorType===6?4:colorType===2?3:colorType===4?2:1
 const stride=width*bpp
 const raw=zlib.inflateSync(Buffer.concat(idatChunks))
 if(raw.length<(stride+1)*height)return null
 const recon=Buffer.alloc(stride*height)
 for(let y=0;y<height;y++){
  const filter=raw[y*(stride+1)]
  const rowIn=y*(stride+1)+1
  const rowOut=y*stride
  for(let x=0;x<stride;x++){
   const val=raw[rowIn+x]
   const a=x>=bpp?recon[rowOut+x-bpp]:0
   const b=y>0?recon[rowOut-stride+x]:0
   const c=(y>0&&x>=bpp)?recon[rowOut-stride+x-bpp]:0
   let out=val
   if(filter===1)out=(val+a)&0xff
   else if(filter===2)out=(val+b)&0xff
   else if(filter===3)out=(val+((a+b)>>1))&0xff
   else if(filter===4)out=(val+paeth(a,b,c))&0xff
   recon[rowOut+x]=out
  }
 }
 const rgba=new Uint8Array(width*height*4)
 for(let i=0,p=0;i<width*height;i++,p+=bpp){
  const o=i*4
  if(colorType===6){rgba[o]=recon[p];rgba[o+1]=recon[p+1];rgba[o+2]=recon[p+2];rgba[o+3]=recon[p+3]}
  else if(colorType===2){rgba[o]=recon[p];rgba[o+1]=recon[p+1];rgba[o+2]=recon[p+2];rgba[o+3]=255}
  else if(colorType===4){rgba[o]=recon[p];rgba[o+1]=recon[p];rgba[o+2]=recon[p];rgba[o+3]=recon[p+1]}
  else{rgba[o]=recon[p];rgba[o+1]=recon[p];rgba[o+2]=recon[p];rgba[o+3]=255}
 }
 return {width,height,rgba}
}

function detectSolidDividerLine(rgba,width,height){
 if(width<16||height<16)return false
 const isUniformSpan=(fixed,isRow)=>{
  const limit=isRow?width:height
  let r0=0,g0=0,b0=0,solid=0,nonFlat=0
  for(let k=0;k<limit;k++){
   const x=isRow?k:fixed,y=isRow?fixed:k
   const i=(y*width+x)*4
   const r=rgba[i],g=rgba[i+1],b=rgba[i+2]
   if(k===0){r0=r;g0=g;b0=b}
   if(Math.abs(r-r0)<=10&&Math.abs(g-g0)<=10&&Math.abs(b-b0)<=10)solid++
   // Adjacent contrast on perpendicular side confirms a divider between panels, not a blank sky
   const nx=isRow?x:Math.min(width-1,x+2),ny=isRow?Math.min(height-1,y+2):y
   const ni=(ny*width+nx)*4
   if(Math.abs(rgba[ni]-r0)+Math.abs(rgba[ni+1]-g0)+Math.abs(rgba[ni+2]-b0)>70)nonFlat++
  }
  const isNeutral=(Math.abs(r0-g0)<=14&&Math.abs(g0-b0)<=14)&&(r0>=235||r0<=25)
  return isNeutral&&solid/limit>=0.95&&nonFlat/limit>=0.35
 }
 for(let y=Math.floor(height*0.18);y<=Math.floor(height*0.82);y++){
  if(isUniformSpan(y,true))return true
 }
 for(let x=Math.floor(width*0.18);x<=Math.floor(width*0.82);x++){
  if(isUniformSpan(x,false))return true
 }
 return false
}

/**
 * Mathematical pixel analysis on an RGBA buffer.
 */
// Average colour by region so a re-encoded or resized photo can be recognised before vision.
function colourGrid(rgba,width,height){
 const sums=new Uint32Array(8*8*3),counts=new Uint32Array(8*8)
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const tile=Math.floor(y*8/height)*8+Math.floor(x*8/width)
  counts[tile]++
  for(let c=0;c<3;c++)sums[tile*3+c]+=rgba[(y*width+x)*4+c]
 }
 return Array.from(sums,(n,i)=>Math.round(n/(counts[Math.floor(i/3)]||1)))
}

function similarGrid(a,b){
 if(!a||!b||a.length!==192||b.length!==192)return false
 let squared=0
 for(let i=0;i<a.length;i++){
  squared+=(a[i]-b[i])**2
  if(squared>25*a.length)return false
 }
 return true
}

export function analyzeRgbaPixels(rgba,width,height){
 if(!rgba||width<=0||height<=0)return {ok:false,reason:'pixel:empty-image'}
 const total=width*height
 const borderBandX=Math.max(1,Math.floor(width*0.06))
 const borderBandY=Math.max(1,Math.floor(height*0.06))
 let borderCount=0,whiteBorderCount=0,whiteTotalCount=0,darkBorderCount=0,darkTotalCount=0,transparentCount=0
 let paperPixelCount=0,lowSatCount=0,inkTransitionCount=0,interiorSampleCount=0
 const buckets=new Map()
 const borderBuckets=new Map()

 for(let y=0;y<height;y++){
  const isBorderY=y<borderBandY||y>=height-borderBandY
  for(let x=0;x<width;x++){
   const i=(y*width+x)*4
   const r=rgba[i],g=rgba[i+1],b=rgba[i+2],a=rgba[i+3]
   const isTransparent=a<32
   const isWhite=isTransparent||(r>=240&&g>=240&&b>=240)
   const isDark=!isTransparent&&r<=26&&g<=26&&b<=26
   const spread=Math.max(r,g,b)-Math.min(r,g,b)
   if(!isTransparent){
    if(spread<=24)lowSatCount++
    if(r>=195&&g>=185&&b>=165&&spread<=38)paperPixelCount++
   }
   if(!isBorderY&&x>=borderBandX&&x<width-borderBandX&&x+1<width){
    interiorSampleCount++
    const ni=(y*width+x+1)*4
    const lum=(r+g+b)/3
    const nLum=(rgba[ni]+rgba[ni+1]+rgba[ni+2])/3
    if(Math.abs(lum-nLum)>75)inkTransitionCount++
   }
   if(isTransparent)transparentCount++
   if(isWhite)whiteTotalCount++
   if(isDark)darkTotalCount++
   const key=((r>>4)<<8)|((g>>4)<<4)|(b>>4)
   buckets.set(key,(buckets.get(key)||0)+1)
   if(isBorderY||x<borderBandX||x>=width-borderBandX){
    borderCount++
    if(isWhite)whiteBorderCount++
    if(isDark)darkBorderCount++
    borderBuckets.set(key,(borderBuckets.get(key)||0)+1)
   }
  }
 }

 const whiteBorderRatio=borderCount?whiteBorderCount/borderCount:0
 const whiteTotalRatio=whiteTotalCount/total
 const darkBorderRatio=borderCount?darkBorderCount/borderCount:0
 const darkTotalRatio=darkTotalCount/total
 const transparentRatio=transparentCount/total
 const paperRatio=paperPixelCount/total
 const lowSatRatio=lowSatCount/total
 const inkTransitionRatio=interiorSampleCount?inkTransitionCount/interiorSampleCount:0
 let maxBucket=0,entropy=0
 for(const count of buckets.values()){
  if(count>maxBucket)maxBucket=count
  const p=count/total
  entropy-=p*Math.log2(p)
 }
 let maxBorderBucket=0
 for(const count of borderBuckets.values()){
  if(count>maxBorderBucket)maxBorderBucket=count
 }
 const dominantColorRatio=maxBucket/total
 const borderUniformityRatio=borderCount?maxBorderBucket/borderCount:0
 const hasCollageGrid=detectSolidDividerLine(rgba,width,height)

 let reason='ok'
 let ok=true
 if(transparentRatio>=0.10){
  ok=false;reason=`pixel:transparent-graphic(${transparentRatio.toFixed(2)})`
 }else if(paperRatio>=0.62&&lowSatRatio>=0.85&&inkTransitionRatio>=0.14&&entropy<4.4){
  ok=false;reason=`pixel:text-document-scan(paper=${paperRatio.toFixed(2)},ink=${inkTransitionRatio.toFixed(2)})`
 }else if(whiteBorderRatio>=0.72&&whiteTotalRatio>=0.42){
  ok=false;reason=`pixel:white-bg-diagram(border=${whiteBorderRatio.toFixed(2)},total=${whiteTotalRatio.toFixed(2)})`
 }else if(darkBorderRatio>=0.78&&darkTotalRatio>=0.50&&entropy<3.4){
  ok=false;reason=`pixel:dark-bg-diagram(border=${darkBorderRatio.toFixed(2)},ent=${entropy.toFixed(2)})`
 }else if(borderUniformityRatio>=0.76&&entropy<3.2){
  ok=false;reason=`pixel:uniform-bg-diagram(border=${borderUniformityRatio.toFixed(2)},ent=${entropy.toFixed(2)})`
 }else if(hasCollageGrid){
  ok=false;reason='pixel:multi-panel-collage'
 }else if(dominantColorRatio>=0.55&&entropy<2.8){
  ok=false;reason=`pixel:flat-illustration(dom=${dominantColorRatio.toFixed(2)},ent=${entropy.toFixed(2)})`
 }else if(entropy<2.0){
  ok=false;reason=`pixel:low-entropy-graphic(ent=${entropy.toFixed(2)})`
 }

 return {
  ok,
  reason,
  colourGrid:colourGrid(rgba,width,height),
  metrics:{
   whiteBorderRatio:Number(whiteBorderRatio.toFixed(3)),
   whiteTotalRatio:Number(whiteTotalRatio.toFixed(3)),
   darkBorderRatio:Number(darkBorderRatio.toFixed(3)),
   darkTotalRatio:Number(darkTotalRatio.toFixed(3)),
   borderUniformityRatio:Number(borderUniformityRatio.toFixed(3)),
   transparentRatio:Number(transparentRatio.toFixed(3)),
   dominantColorRatio:Number(dominantColorRatio.toFixed(3)),
   colorEntropy:Number(entropy.toFixed(3)),
   hasCollageGrid,
  },
 }
}

/** Bump when a threshold or the list of ambiguous verdicts changes: cached verdicts are tied to it. */
export const PIXEL_POLICY_VERSION='px3'
/**
 * A plain dark or uniform background fits a chart, but just as well an eclipse, a
 * planet, a sea lion under water or a studio portrait. Pixels cannot tell these
 * apart, so such images go on to the image check instead of being refused here.
 */
const AMBIGUOUS_VERDICT=/^pixel:(?:dark-bg-diagram|uniform-bg-diagram|flat-illustration|low-entropy-graphic)\b/
const TRANSIENT_VERDICT=/^pixel:(?:error|http-|skipped-no-decoder)/
export const isAmbiguousPixelVerdict=reason=>AMBIGUOUS_VERDICT.test(String(reason||''))

/**
 * Pixel gate shared by pool preparation and publishing.
 * `deferAmbiguous` must only be true when the image check runs afterwards; without
 * it an ambiguous image is refused, as before. Ambiguous images are placed last.
 */
export async function filterPhotosByPixels(photos,{fetchImpl=fetch,browserDecoder=null,cache=null,bufferCache=null,deferAmbiguous=false,onReject=null,compareWith=[]}={}){
 const clean=[],ambiguous=[]
 for(const photo of photos||[]){
  const key=`${PIXEL_POLICY_VERSION}:${photo.url}`
  let verdict=cache?.get?.('media',key)
  if(!verdict){
   verdict=await inspectImageUrlPixels(photo.url,{fetchImpl,browserDecoder,bufferCache})
   // A failed download says nothing about the image, so it is not remembered.
   if(!TRANSIENT_VERDICT.test(verdict.reason))cache?.set?.('media',key,{ok:verdict.ok,reason:verdict.reason,colourGrid:verdict.colourGrid})
  }
  if(verdict.ok)clean.push({...photo,colourGrid:verdict.colourGrid})
  else if(deferAmbiguous&&isAmbiguousPixelVerdict(verdict.reason))ambiguous.push({...photo,colourGrid:verdict.colourGrid,pixelSuspect:verdict.reason})
  else onReject?.(photo,verdict.reason)
 }
 const kept=[]
 for(const photo of [...clean,...ambiguous]){
  if([...compareWith,...kept].some(p=>similarGrid(p.colourGrid,photo.colourGrid))){
   onReject?.(photo,'pixel:near-duplicate')
  }else kept.push({...photo,imageId:'IMG_'+kept.length})
 }
 return kept
}

function resolveChromeExec(){
 const p=chromium.executablePath()
 if(p&&fs.existsSync(p))return p
 for(const c of ['/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome']){
  if(fs.existsSync(c))return c
 }
 return undefined
}

/** Shared headless Chromium <canvas> decoder for JPEG/WebP/PNG buffers (max 128x128 sample). */
export async function createBrowserPixelDecoder(){
 const executablePath=resolveChromeExec()
 const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})})
 const page=await browser.newPage()
 await page.setContent('<!doctype html><canvas id="c"></canvas>')
 return {
  async contactSheets(parts){
   return page.evaluate(async images=>{
    const sheets=[]
    for(let start=0;start<images.length;start+=4){
     const canvas=document.createElement('canvas')
     canvas.width=1024
     canvas.height=images.length-start>2?1024:512
     const ctx=canvas.getContext('2d')
     ctx.fillStyle='white'
     ctx.fillRect(0,0,canvas.width,canvas.height)
     ctx.font='bold 22px sans-serif'
     ctx.fillStyle='black'
     for(const [i,{inlineData}] of images.slice(start,start+4).entries()){
      const photo=new Image()
      photo.src='data:'+inlineData.mimeType+';base64,'+inlineData.data
      await photo.decode()
      const scale=Math.min(504/photo.naturalWidth,476/photo.naturalHeight,1)
      const w=photo.naturalWidth*scale,h=photo.naturalHeight*scale
      const x=i%2*512,y=Math.floor(i/2)*512
      ctx.fillText('Image #'+(start+i+1),x+8,y+24)
      ctx.drawImage(photo,x+(512-w)/2,y+30+(480-h)/2,w,h)
     }
     sheets.push({inlineData:{mimeType:'image/jpeg',data:canvas.toDataURL('image/jpeg',0.94).split(',')[1]}})
    }
    return sheets
   },parts)
  },
  async decode(buffer,mime='image/jpeg'){
   const dataUrl=`data:${mime};base64,${Buffer.from(buffer).toString('base64')}`
   const res=await page.evaluate(async url=>{
    const img=new Image()
    img.src=url
    await img.decode()
    const maxDim=128
    const scale=Math.min(1,maxDim/Math.max(img.naturalWidth,img.naturalHeight))
    const w=Math.max(1,Math.round(img.naturalWidth*scale))
    const h=Math.max(1,Math.round(img.naturalHeight*scale))
    const c=document.getElementById('c')
    c.width=w;c.height=h
    const ctx=c.getContext('2d',{willReadFrequently:true})
    ctx.clearRect(0,0,w,h)
    ctx.drawImage(img,0,0,w,h)
    return {width:w,height:h,rgba:Array.from(ctx.getImageData(0,0,w,h).data)}
   },dataUrl)
   return {width:res.width,height:res.height,rgba:new Uint8Array(res.rgba)}
  },
  async close(){await browser.close()},
 }
}

export async function inspectImageUrlPixels(url,{fetchImpl=fetch,browserDecoder=null,timeoutMs=8000,bufferCache=null}={}){
 if(!url||typeof fetchImpl!=='function')return {ok:false,reason:'pixel:missing-url'}
 try{
  let buf=null,mime='image/jpeg'
  const cached=bufferCache instanceof Map?bufferCache.get(url):null
  if(cached&&cached.buf){
   buf=cached.buf
   mime=cached.mime||mime
  }else{
   const reqHeaders={'User-Agent':'SAGA-Editorial-Reader/1.0 (https://saga.id.vn)'}
   const res=await fetchImpl(url,{headers:reqHeaders,signal:AbortSignal.timeout(timeoutMs)})
   if(res?.status===429)checkWikiResponse(res)
   if(!res?.ok)return {ok:false,reason:`pixel:http-${res?.status||0}`}
   mime=String(res.headers?.get?.('content-type')||'').split(';')[0].trim().toLowerCase()||'image/jpeg'
   if(mime.includes('svg'))return {ok:false,reason:'pixel:svg-disallowed'}
   buf=Buffer.from(await res.arrayBuffer())
   if(!buf.byteLength)return {ok:false,reason:'pixel:empty-buffer'}
   if(bufferCache instanceof Map)bufferCache.set(url,{buf,mime})
  }
  const png=mime==='image/png'?decodePngRgba(buf):null
  if(png)return analyzeRgbaPixels(png.rgba,png.width,png.height)
  if(browserDecoder){
   const decoded=await browserDecoder.decode(buf,mime)
   return analyzeRgbaPixels(decoded.rgba,decoded.width,decoded.height)
  }
  return {ok:false,reason:'pixel:skipped-no-decoder'}
 }catch(err){
  if(err instanceof WikiApiPause)throw err
  return {ok:false,reason:`pixel:error:${err?.message||'unknown'}`}
 }
}
