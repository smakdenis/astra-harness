'use strict'
// A deterministic 300+ KiB RGB PNG. Stored blocks keep the transport payload
// large without a binary fixture or a dependency on platform image codecs.
const {deflateSync,crc32}=require('node:zlib')
module.exports=function phoneImage(){
  const chunk=(kind,data)=>{
    const payload=Buffer.concat([Buffer.from(kind),data])
    const bytes=Buffer.alloc(data.length+12)
    bytes.writeUInt32BE(data.length)
    payload.copy(bytes,4)
    bytes.writeUInt32BE(crc32(payload),bytes.length-4)
    return bytes
  }
  const n=320,header=Buffer.alloc(13),image=Buffer.alloc(n*(3*n+1))
  header.writeUInt32BE(n);header.writeUInt32BE(n,4);header[8]=8;header[9]=2
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const start=y*(3*n+1)+1+3*x
    image[start]=x;image[start+1]=y;image[start+2]=x+y
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(image,{level:0})),chunk('IEND',Buffer.alloc(0))])
}
