'use strict'
// The author fixes the composition. Models may emit coordinates, never markup.
function geometry(text) {
  const spec=JSON.parse(text)
  const keys=['width','height','count','mx','my','gap']
  if(!spec||Object.keys(spec).length!==keys.length||
    !keys.every(k=>Number.isSafeInteger(spec[k])&&spec[k]>=0&&spec[k]<=10000))
    throw Error('Invalid dimensions')
  const {width,height,count,mx,my,gap}=spec
  const w=(width-2*mx-(count-1)*gap)/count,h=height-2*my
  if(count<1||count>10||!Number.isInteger(w)||w<1||h<1) throw Error('Grid does not fit')
  return Array.from({length:count},(_,i)=>[mx+i*(w+gap),my,w,h])
}
function validate(text,reply) {
  const boxes=geometry(text)
  if(JSON.stringify(JSON.parse(reply))!==JSON.stringify(boxes)) throw Error('Layout mismatch')
  return JSON.stringify(boxes)
}
const instruction='Только JSON массив [[x,y,w,h],...]. Построй count равных прямоугольников слева направо на холсте width × height, с полями mx с обеих сторон по горизонтали, my сверху и снизу, зазором gap. Заполни доступную площадь.'
module.exports={geometry,validate,instruction}
