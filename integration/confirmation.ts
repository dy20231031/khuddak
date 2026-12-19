import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {ValidationError} from '../server/src/domain.ts'

// Store opaque comparison IDs instead of receipt content or names.
export function confirmations(directory:string) {
  const db = new DatabaseSync(join(directory,'review.sqlite'))
  db.exec('CREATE TABLE IF NOT EXISTS decisions (seq INTEGER PRIMARY KEY, ref TEXT NOT NULL, confirmed INTEGER NOT NULL, stamp TEXT NOT NULL)')
  db.exec('CREATE INDEX IF NOT EXISTS decisions_by_ref ON decisions(ref,seq)')
  const latest=db.prepare('SELECT confirmed,stamp FROM decisions WHERE ref=? ORDER BY seq DESC LIMIT 1')
  const insert=db.prepare('INSERT INTO decisions(ref,confirmed,stamp) VALUES(?,?,?)')
  const check=(ref:unknown)=>{
    if(typeof ref!=='string'||!/^[a-f0-9]{64}$/.test(ref))throw new ValidationError(422,'REF','검토 대상 식별자가 올바르지 않습니다.')
    return ref
  }
  function read(ref:string){
    const row=latest.get(check(ref))
    return {ref,confirmed:!!row?.confirmed,stamp:row?.stamp??null}
  }
  function update(ref:string,confirmed:boolean,previous:string|null){
    const current=read(ref)
    if(typeof confirmed!=='boolean') throw new ValidationError(422,'CHECK','검토 여부를 선택하세요.')
    if(current.confirmed===confirmed)return current
    if(previous!==current.stamp)throw new ValidationError(409,'STALE','검토 상태가 바뀌었습니다. 다시 확인하세요.')
    const now=new Date(Math.max(Date.now(),Date.parse(String(current.stamp??''))+1||0)).toISOString()
    insert.run(ref,Number(confirmed),now)
    return read(ref)
  }
  return {read,update,close:()=>db.close()}
}
