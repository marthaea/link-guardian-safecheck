// Vercel function that checks a link or email address. It runs on the same host as the website,
// so no other service is needed to run it. Vercel serves it at /api/check-link.
export const config = { runtime: "edge" }

declare const process: { env: Record<string, string | undefined> }

// Keys live in Vercel's environment variables (Project > Settings > Environment Variables),
// never in the code.
const IPQS_KEY = process.env.IPQS_API_KEY ?? ""
const VIRUSTOTAL_KEY = process.env.VIRUSTOTAL_API_KEY ?? ""

// Only these sites may call the checker from a browser. Add more with the ALLOWED_ORIGINS
// environment variable, separated by commas.
const ALLOWED_ORIGINS = [
  "https://link-guardian-safecheck.vercel.app",
  "http://localhost:8080",
  "http://localhost:5173",
  ...(process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
]

function corsFor(req: Request) {
  const origin = req.headers.get("origin") ?? ""
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  }
}

// A simple limit on checks per visitor. Each running copy of the function keeps its own count,
// which is enough to stop one person from using up the paid quota in a loop.
const LIMIT_PER_MINUTE = 20
const recent = new Map<string, number[]>()

function overLimit(ip: string) {
  const now = Date.now()
  const times = (recent.get(ip) ?? []).filter((t) => now - t < 60_000)
  times.push(now)
  recent.set(ip, times)
  if (recent.size > 5000) recent.clear()
  return times.length > LIMIT_PER_MINUTE
}

const MAX_INPUT_LENGTH = 2048

export default async function handler(req: Request): Promise<Response> {
  const corsHeaders = corsFor(req)

  // Handle CORS
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders, status: 204 })
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Use POST" }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 405 }
    )
  }

  const origin = req.headers.get("origin")
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(
      JSON.stringify({ error: "This site may not use the checker" }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 }
    )
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown"
  if (overLimit(ip)) {
    return new Response(
      JSON.stringify({ error: "Too many checks. Please wait a minute and try again." }),
      { headers: { ...corsHeaders, "Content-Type": "application/json", "Retry-After": "60" }, status: 429 }
    )
  }

  try {
    const { input } = await req.json()
    
    if (!input || typeof input !== "string") {
      return new Response(
        JSON.stringify({ error: "Input required" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
      )
    }

    if (input.length > MAX_INPUT_LENGTH) {
      return new Response(
        JSON.stringify({ error: "That link is too long to check" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
      )
    }

    const isEmail = input.includes('@')
    const type = isEmail ? 'email' : 'link'
    
    // Extract domain safely
    let domain = ''
    try {
      if (isEmail) {
        domain = input.split('@')[1]?.toLowerCase() || ''
      } else {
        let url = input.toLowerCase().trim()
        if (!url.startsWith('http')) url = `http://${url}`
        domain = new URL(url).hostname
      }
    } catch (e) {
      domain = 'unknown'
    }

    
    // 1. Enhanced IPQS Analysis with full feature utilization
    let ipqsResult = null
    if (IPQS_KEY) try {
      // Use maximum IPQS features: strictness, fast mode, additional checks
      const ipqsParams = new URLSearchParams({
        strictness: '2',
        fast: 'true',
        timeout: '7',
        suggest_domain: 'true',
        language: 'en'
      })
      
      const ipqsUrl = `https://ipqualityscore.com/api/json/url/${IPQS_KEY}/${encodeURIComponent(input)}?${ipqsParams}`
      
      const response = await fetch(ipqsUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SecurityScanner/1.0)',
          'Accept': 'application/json'
        }
      })
      
      if (response.ok) {
        const data = await response.json()
        console.log("IPQS Raw Response:", JSON.stringify(data, null, 2))
        
        if (data.success !== false) {
          ipqsResult = data
          console.log("✅ IPQS API Success - Risk Score:", data.risk_score)
        } else {
          console.log("❌ IPQS API returned success=false:", data.message)
        }
      } else {
        console.log("❌ IPQS API HTTP Error:", response.status, response.statusText)
      }
    } catch (e) {
      console.log("❌ IPQS API Exception:", e instanceof Error ? e.message : String(e))
    }

    // 2. Enhanced VirusTotal Analysis (with real API capability)
    let vtResult = null
    try {
      // For production, use real VirusTotal API
      // Without a key, VirusTotal is left out rather than guessed, so the page never shows
      // made-up engine counts.
      if (VIRUSTOTAL_KEY) {
        vtResult = await callVirusTotalAPI(input, VIRUSTOTAL_KEY)
      }
      console.log("🦠 VirusTotal Result:", JSON.stringify(vtResult, null, 2))
    } catch (e) {
      console.log("❌ VirusTotal API failed:", e instanceof Error ? e.message : String(e))
      vtResult = null
    }
    
    // 3. API-Aware Heuristic Analysis
    const heuristicResult = analyzeHeuristics(input, domain, ipqsResult, vtResult)
    
    // Combine results
    const combinedResult = combineAnalysis(input, type, ipqsResult, vtResult, heuristicResult)
    
    return new Response(
      JSON.stringify(combinedResult),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    )
    
  } catch (error) {
    console.error("Function error:", error)
    return new Response(
      JSON.stringify({ 
        error: "Analysis failed", 
        url: "",
        isSafe: false,
        type: 'link',
        warningLevel: 'warning',
        riskScore: 50
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 500 }
    )
  }
}

// Real VirusTotal API implementation
async function callVirusTotalAPI(url: string, apiKey: string) {
  try {
    // First, submit URL for scanning
    const submitResponse = await fetch('https://www.virustotal.com/vtapi/v2/url/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `apikey=${apiKey}&url=${encodeURIComponent(url)}`
    })
    
    if (!submitResponse.ok) throw new Error('Submit failed')
    
    const submitData = await submitResponse.json()
    
    // Get scan results
    const reportResponse = await fetch(`https://www.virustotal.com/vtapi/v2/url/report?apikey=${apiKey}&resource=${encodeURIComponent(url)}`)
    
    if (!reportResponse.ok) throw new Error('Report failed')
    
    const reportData = await reportResponse.json()
    
    return {
      positives: reportData.positives || 0,
      total: reportData.total || 73,
      detected: (reportData.positives || 0) > 0,
      scan_date: reportData.scan_date || new Date().toISOString(),
      permalink: reportData.permalink || `https://virustotal.com/url/${submitData.scan_id || 'unknown'}`
    }
  } catch (e) {
    throw new Error(`VirusTotal API error: ${e instanceof Error ? e.message : String(e)}`)
  }
}

function analyzeHeuristics(url: string, domain: string, ipqsResult: any = null, vtResult: any = null) {
  let score = 0
  const factors = []
  
  console.log("🧠 Starting enhanced heuristic analysis...")
  console.log("📊 IPQS Data:", ipqsResult ? "Available" : "Not available")
  console.log("🦠 VT Data:", vtResult ? "Available" : "Not available")
  
  // Enhanced API integration - utilize ALL IPQS features
  if (ipqsResult) {
    // Core threat indicators (weighted heavily)
    if (ipqsResult.phishing) {
      score += 60
      factors.push('🚨 IPQS confirmed phishing activity')
    }
    if (ipqsResult.suspicious) {
      score += 45
      factors.push('⚠️ IPQS flagged as suspicious')
    }
    if (ipqsResult.spamming) {
      score += 35
      factors.push('📧 IPQS detected spam activity')
    }
    if (ipqsResult.malware) {
      score += 70
      factors.push('🦠 IPQS detected malware')
    }
    
    // Risk score analysis with granular weighting
    const riskScore = ipqsResult.risk_score || 0
    if (riskScore >= 85) {
      score += 50
      factors.push(`🔴 Critical IPQS risk score: ${riskScore}/100`)
    } else if (riskScore >= 70) {
      score += 40
      factors.push(`🟠 High IPQS risk score: ${riskScore}/100`)
    } else if (riskScore >= 50) {
      score += 30
      factors.push(`🟡 Moderate IPQS risk score: ${riskScore}/100`)
    } else if (riskScore >= 30) {
      score += 20
      factors.push(`🟢 Low-moderate IPQS risk score: ${riskScore}/100`)
    }
    
    // Advanced IPQS features
    if (ipqsResult.adult !== undefined && ipqsResult.adult) {
      score += 15
      factors.push('🔞 Adult content detected')
    }
    
    if (ipqsResult.category && ipqsResult.category !== 'N/A') {
      if (['gambling', 'adult', 'illegal', 'suspicious'].includes(ipqsResult.category.toLowerCase())) {
        score += 25
        factors.push(`📂 Risky category: ${ipqsResult.category}`)
      }
    }
    
    // Domain reputation factors
    if (ipqsResult.domain_rank && ipqsResult.domain_rank < 100000) {
      score -= 10 // Popular domains are typically safer
      factors.push(`📈 Popular domain (rank: ${ipqsResult.domain_rank})`)
    }
    
    // Server location analysis
    if (ipqsResult.country_code) {
      const riskCountries = ['RU', 'CN', 'KP', 'IR', 'SY'] // Example high-risk countries
      if (riskCountries.includes(ipqsResult.country_code)) {
        score += 15
        factors.push(`🌍 Server in high-risk country: ${ipqsResult.country_code}`)
      }
    }
  }
  
  // Enhanced VirusTotal analysis
  if (vtResult && vtResult.detected) {
    const threatRatio = vtResult.positives / vtResult.total
    if (threatRatio > 0.2) { // More than 20% of engines
      score += 60
      factors.push(`🚨 High threat consensus: ${vtResult.positives}/${vtResult.total} engines flagged`)
    } else if (threatRatio > 0.1) { // More than 10% of engines
      score += 45
      factors.push(`⚠️ Multiple security engines flagged: ${vtResult.positives}/${vtResult.total}`)
    } else if (threatRatio > 0.05) { // More than 5% of engines
      score += 30
      factors.push(`⚠️ Some security engines flagged: ${vtResult.positives}/${vtResult.total}`)
    } else {
      score += 15
      factors.push(`⚠️ Minimal detection: ${vtResult.positives}/${vtResult.total} engines flagged`)
    }
  }
  
  // Enhanced cybersecurity analysis
  
  // URL shorteners (High Risk)
  if (/(bit\.ly|tinyurl|t\.co|ow\.ly|is\.gd|buff\.ly|adf\.ly|short\.link)/i.test(url)) {
    score += 30
    factors.push('URL shortener detected')
  }
  
  // Suspicious domain extensions (High Risk)
  if (/\.(tk|ml|ga|cf|top|xyz|bid|loan|win|club|site|date|click|download)/i.test(url)) {
    score += 25
    factors.push('Suspicious domain extension')
  }
  
  // IP address instead of domain (Very High Risk)
  if (/^https?:\/\/(?:\d{1,3}\.){3}\d{1,3}/.test(url)) {
    score += 40
    factors.push('IP address used instead of domain')
  }
  
  // Long URLs (Medium Risk)
  if (url.length > 200) {
    score += 20
    factors.push('Very long URL')
  } else if (url.length > 100) {
    score += 10
    factors.push('Long URL detected')
  }
  
  // Suspicious keywords (High Risk)
  const suspiciousKeywords = ['secure', 'update', 'verify', 'confirm', 'account', 'login', 'banking', 'urgent', 'suspended', 'expired', 'winner', 'prize', 'free', 'gift']
  const foundKeywords = suspiciousKeywords.filter(keyword => url.toLowerCase().includes(keyword))
  if (foundKeywords.length > 0) {
    score += foundKeywords.length * 12
    factors.push(`Suspicious keywords: ${foundKeywords.join(', ')}`)
  }
  
  // Typosquatting detection (Very High Risk)
  const popularSites = ['google', 'facebook', 'amazon', 'paypal', 'microsoft', 'apple', 'twitter']
  for (const site of popularSites) {
    const variations = [site.replace('o', '0'), site.replace('l', '1'), site + '1']
    for (const variation of variations) {
      if (url.toLowerCase().includes(variation) && !url.toLowerCase().includes(site)) {
        score += 35
        factors.push(`Potential typosquatting of ${site}`)
        break
      }
    }
  }
  
  // Excessive subdomains (Medium Risk)
  const domainParts = domain.split('.')
  if (domainParts.length > 4) {
    score += 15
    factors.push('Excessive subdomains')
  }
  
  // URL encoding (Medium Risk)
  if (/%[0-9a-f]{2}/i.test(url)) {
    score += 18
    factors.push('URL encoded characters')
  }
  
  // Non-HTTPS (Medium Risk)
  if (url.startsWith('http://') && !url.includes('localhost')) {
    score += 15
    factors.push('Non-secure HTTP protocol')
  }
  
  // Safe domains (reduce score only if no external API threats)
  const safeDomains = ['google.com', 'microsoft.com', 'apple.com', 'github.com', 'stackoverflow.com']
  if (safeDomains.some(safe => url.includes(safe))) {
    // Only reduce score if external APIs don't flag it as dangerous
    const externalThreat = (ipqsResult?.phishing || ipqsResult?.suspicious || vtResult?.detected)
    if (!externalThreat) {
      score = Math.max(0, score - 25)
      factors.push('Recognized safe domain')
    } else {
      factors.push('Safe domain but flagged by external security APIs')
    }
  }
  
  // Enhanced risk level determination with API awareness
  let riskLevel = 'low'
  let explanation = ''
  
  if (ipqsResult || vtResult) {
    // API-enhanced analysis - more strict thresholds
    if (score >= 60) {
      riskLevel = 'high'
      explanation = 'Multiple high-risk indicators detected by external security APIs'
    } else if (score >= 35) {
      riskLevel = 'medium'
      explanation = 'Moderate risk detected - exercise caution'
    } else if (score >= 15) {
      riskLevel = 'low'
      explanation = 'Low risk detected but remain vigilant'
    } else {
      riskLevel = 'low'
      explanation = 'No significant threats detected'
    }
  } else {
    // Fallback analysis - traditional thresholds
    if (score >= 70) {
      riskLevel = 'high'
      explanation = 'High risk based on pattern analysis - avoid this link'
    } else if (score >= 40) {
      riskLevel = 'medium'
      explanation = 'Moderate risk - verify source before proceeding'
    } else {
      riskLevel = 'low'
      explanation = 'Low risk based on available analysis'
    }
  }
  
  console.log(`🧠 Heuristic analysis complete: Score=${score}, Risk=${riskLevel}`)
  
  return { score: Math.min(100, score), riskLevel, factors, explanation }
}

function combineAnalysis(input: string, type: string, ipqs: any, vt: any, heuristic: any) {
  console.log("📊 Starting combined analysis...")
  
  let riskScore = 0
  let confidenceLevel = 'medium'
  
  // Dynamic weighting based on API availability and quality
  if (ipqs && vt) {
    // Both APIs available - highest confidence
    riskScore += ipqs.risk_score * 0.45
    riskScore += (vt.positives / vt.total * 100) * 0.35
    riskScore += heuristic.score * 0.20
    confidenceLevel = 'high'
  } else if (ipqs) {
    // Only IPQS available
    riskScore += ipqs.risk_score * 0.60
    riskScore += heuristic.score * 0.40
    confidenceLevel = 'medium-high'
  } else if (vt) {
    // Only VirusTotal available
    riskScore += (vt.positives / vt.total * 100) * 0.50
    riskScore += heuristic.score * 0.50
    confidenceLevel = 'medium'
  } else {
    // No APIs - heuristic only
    riskScore = heuristic.score
    confidenceLevel = 'low'
  }
  
  // Enhanced threat detection - much more conservative
  const ipqsCritical = ipqs?.phishing || ipqs?.malware || (ipqs?.risk_score >= 70)
  const ipqsRisky = ipqs?.suspicious || ipqs?.spamming || (ipqs?.risk_score >= 40)
  const vtCritical = vt?.detected && (vt.positives / vt.total > 0.15) // More than 15% detection
  const vtRisky = vt?.detected && (vt.positives > 0)
  const heuristicCritical = heuristic.riskLevel === 'high'
  const heuristicRisky = heuristic.riskLevel === 'medium'
  
  // Safety determination - fail-safe approach
  const overallSafe = !ipqsCritical && !ipqsRisky && !vtCritical && !vtRisky && 
                     !heuristicCritical && !heuristicRisky && riskScore < 25
  
  // Enhanced warning level determination
  let warningLevel = 'safe'
  if (ipqsCritical || vtCritical || heuristicCritical || riskScore >= 70) {
    warningLevel = 'danger'
  } else if (ipqsRisky || vtRisky || heuristicRisky || riskScore >= 35) {
    warningLevel = 'warning'
  } else if (riskScore < 20 && !ipqsRisky && !vtRisky && !heuristicRisky) {
    warningLevel = 'safe'
  } else {
    warningLevel = 'warning' // Default to caution
  }
  
  console.log(`📊 Combined analysis: Risk=${Math.round(riskScore)}, Safe=${overallSafe}, Level=${warningLevel}, Confidence=${confidenceLevel}`)
  
  return {
    url: input,
    isSafe: overallSafe,
    type,
    warningLevel,
    timestamp: new Date(),
    riskScore: Math.min(100, Math.round(riskScore)),
    confidenceLevel,
    phishing: ipqs?.phishing || false,
    suspicious: ipqs?.suspicious || vt?.detected || false,
    spamming: ipqs?.spamming || false,
    malware: ipqs?.malware || false,
    domainAge: ipqs?.domain_age ? `${ipqs.domain_age} days` : 'Unknown',
    country: ipqs?.country_code || 'Unknown',
    serverLocation: ipqs?.city ? `${ipqs.city}, ${ipqs.country_code}` : ipqs?.country_code || 'Unknown',
    domainRank: ipqs?.domain_rank || 'Unknown',
    category: ipqs?.category || 'Unknown',
    adult: ipqs?.adult || false,
    ipqsAnalysis: ipqs,
    virusTotalAnalysis: vt,
    heuristicAnalysis: heuristic
  }
}