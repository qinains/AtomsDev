type Limits = { hourly:number; daily:number; concurrent:number }

export class RunLimits {
  private active = 0
  private count = 0
  private day = -1
  private hour = -1
  private byClient = new Map<string,number>()

  constructor(private limits:Limits) {}
  reserve(client:string, now=Date.now()) {
    const hour = Math.floor(now/3600000)
    const day = Math.floor(hour/24)
    if (day!==this.day) { this.day=day; this.count=0 }
    if (hour!==this.hour) { this.hour=hour; this.byClient.clear() }
    const used = this.byClient.get(client) ?? 0
    if (used>=this.limits.hourly || this.count>=this.limits.daily || this.active>=this.limits.concurrent) return null
    this.count++
    this.active++
    this.byClient.set(client,used+1)
    let released = false
    return () => {
      if (!released) this.active--
      released = true
    }
  }
}
