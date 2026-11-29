import React, { useState, useEffect } from 'react'
import {
  ShieldCheck,
  Key,
  Binary,
  Clock,
  FileCode,
  Copy,
  Check,
  Sparkles,
  RefreshCw,
  Hash,
  Unlock,
  Lock,
  Zap,
} from 'lucide-react'
import { cryptoDevToolsService, JwtDecoded, HashResult, EpochConverted, KeyPairResult } from '../../services/cryptoDevToolsService'
import './CryptoDevToolsView.css'

type CryptoTab = 'jwt' | 'hashes' | 'encoders' | 'generators' | 'epoch' | 'formats' | 'keypair' | 'totp' | 'x509' | 'aes'

interface CryptoDevToolsViewProps {
  onClose?: () => void
  isDocked?: boolean
  dockPosition?: 'right' | 'bottom'
}

export const CryptoDevToolsView: React.FC<CryptoDevToolsViewProps> = () => {
  const [activeTab, setActiveTab] = useState<CryptoTab>('jwt')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  // 1. JWT State
  const [jwtInput, setJwtInput] = useState<string>('')
  const [decodedJwt, setDecodedJwt] = useState<JwtDecoded | null>(null)
  const [jwtMode, setJwtMode] = useState<'hmac' | 'asymmetric'>('hmac')
  const [jwtSecret, setJwtSecret] = useState<string>('my-256-bit-secret')
  const [jwtAlg, setJwtAlg] = useState<'HS256' | 'HS384' | 'HS512'>('HS256')
  const [jwtAsymAlg, setJwtAsymAlg] = useState<'RS256' | 'ES256' | 'EdDSA'>('ES256')
  const [jwtPublicOrJwk, setJwtPublicOrJwk] = useState<string>('')
  const [jwtPrivatePem, setJwtPrivatePem] = useState<string>('')
  const [jwtPayloadDraft, setJwtPayloadDraft] = useState<string>('')
  const [jwtPayloadError, setJwtPayloadError] = useState<string | null>(null)
  const [jwtVerifyResult, setJwtVerifyResult] = useState<{ valid: boolean; algorithm: string; matchedKid?: string; reason?: string } | null>(null)

  // 2. Hash State (+ KDF & File Checksum)
  const [hashInput, setHashInput] = useState<string>('Hello IndoctrinatedEdit')
  const [hmacKey, setHmacKey] = useState<string>('secret_key_123')
  const [hashes, setHashes] = useState<HashResult[]>([])
  const [kdfAlgo, setKdfAlgo] = useState<'scrypt' | 'pbkdf2'>('scrypt')
  const [kdfPassword, setKdfPassword] = useState<string>('correct-horse-battery-staple')
  const [kdfSalt, setKdfSalt] = useState<string>('')
  const [kdfResult, setKdfResult] = useState<{ formatted?: string; hashHex?: string; salt?: string; error?: string } | null>(null)
  const [fileChecksumResult, setFileChecksumResult] = useState<{
    name: string
    sizeBytes: number
    md5: string
    sha1: string
    sha256: string
    sha512: string
  } | null>(null)
  const [expectedChecksum, setExpectedChecksum] = useState<string>('')

  // 3. Encoder State
  const [encodeType, setEncodeType] = useState<string>('base64')
  const [encodeMode, setEncodeMode] = useState<'encode' | 'decode'>('encode')
  const [encodeInput, setEncodeInput] = useState<string>('Liquid Glass Specular Engine')
  const [encodedOutput, setEncodedOutput] = useState<string>('')

  // 4. Generator State
  const [generatedUuid4, setGeneratedUuid4] = useState<string>('')
  const [generatedUuid7, setGeneratedUuid7] = useState<string>('')
  const [generatedUlid, setGeneratedUlid] = useState<string>('')
  const [generatedApiKey, setGeneratedApiKey] = useState<string>('')
  const [generatedPassword, setGeneratedPassword] = useState<string>('')

  // 5. Epoch State
  const [epochInput, setEpochInput] = useState<string>(Math.floor(Date.now() / 1000).toString())
  const [epochResult, setEpochResult] = useState<EpochConverted | null>(null)

  // 6. Format Transformer State
  const [formatFrom, setFormatFrom] = useState<'json' | 'yaml' | 'toml' | 'csv'>('json')
  const [formatTo, setFormatTo] = useState<'json' | 'yaml' | 'toml' | 'xml' | 'csv'>('yaml')
  const [formatInput, setFormatInput] = useState<string>(
    JSON.stringify(
      {
        name: 'IndoctrinatedEdit',
        version: '3.0.0',
        features: ['terminals', 'problems', 'database', 'rest', 'debug', 'crypto', 'preview'],
      },
      null,
      2
    )
  )
  const [formatOutput, setFormatOutput] = useState<string>('')

  // 7. KeyPair State
  const [keyPairType, setKeyPairType] = useState<KeyPairResult['keyType']>('RSA-2048')
  const [keyPairResult, setKeyPairResult] = useState<(KeyPairResult & { fingerprint?: string }) | null>(null)
  const [keyPairError, setKeyPairError] = useState<string | null>(null)
  const [isGeneratingKey, setIsGeneratingKey] = useState<boolean>(false)
  const [jwkExportText, setJwkExportText] = useState<string>('')

  // 8. TOTP 2FA State (RFC 6238 Web Crypto HMAC-SHA1)
  const [totpSecret, setTotpSecret] = useState<string>('JBSWY3DPEHPK3PXP')
  const [totpData, setTotpData] = useState<{ code: string; remainingSeconds: number; uri: string } | null>(null)

  // 9. X.509 Certificate Inspector & Live TLS State
  const [x509Pem, setX509Pem] = useState<string>('')
  const [x509Result, setX509Result] = useState<ReturnType<typeof cryptoDevToolsService.inspectCertificate> | null>(null)
  const [tlsHost, setTlsHost] = useState<string>('example.com')
  const [tlsPort, setTlsPort] = useState<number>(443)
  const [tlsProbeResult, setTlsProbeResult] = useState<any>(null)
  const [isProbingTls, setIsProbingTls] = useState<boolean>(false)

  // 10. AES-256-GCM Encrypt/Decrypt State
  const [aesPassphrase, setAesPassphrase] = useState<string>('')
  const [aesInput, setAesInput] = useState<string>('Top secret payload')
  const [aesOutput, setAesOutput] = useState<string>('')
  const [aesError, setAesError] = useState<string | null>(null)

  // Initialize defaults
  useEffect(() => {
    const sampleToken = cryptoDevToolsService.generateSampleJwt()
    setJwtInput(sampleToken)
    const dec = cryptoDevToolsService.decodeJwt(sampleToken)
    setDecodedJwt(dec)
    if (!dec.error) {
      setJwtPayloadDraft(JSON.stringify(dec.payload, null, 2))
    }

    handleComputeHashes(hashInput, hmacKey)
    handleRunCodec(encodeInput, encodeType, 'encode')
    handleGenerateAllIdentifiers()
    handleConvertEpoch(epochInput)
    handleTransformFormat(formatInput, formatFrom, formatTo)
    handleGenerateKeyPair(keyPairType)
    let cancelled = false
    void cryptoDevToolsService
      .generateTotpAsync(totpSecret)
      .then((d) => {
        if (!cancelled) setTotpData(d)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (activeTab !== 'totp') return
    let cancelled = false
    const tick = () => {
      void cryptoDevToolsService
        .generateTotpAsync(totpSecret)
        .then((d) => {
          if (!cancelled) setTotpData(d)
        })
        .catch(() => {})
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [activeTab, totpSecret])

  const copyToClipboard = (text: string, keyId: string) => {
    try {
      void navigator.clipboard?.writeText(text)
    } catch {
      // ignore clipboard denial
    }
    setCopiedKey(keyId)
    setTimeout(() => setCopiedKey(null), 1800)
  }

  const parseJwtPayloadDraft = (): Record<string, any> | null => {
    try {
      const payload = jwtPayloadDraft.trim()
        ? JSON.parse(jwtPayloadDraft)
        : decodedJwt && !decodedJwt.error && Object.keys(decodedJwt.payload).length > 0
          ? decodedJwt.payload
          : { sub: 'usr_1', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }
      setJwtPayloadError(null)
      return payload
    } catch (err: any) {
      setJwtPayloadError(`Invalid Payload JSON: ${err?.message || 'Syntax error'}`)
      return null
    }
  }

  // --- Handlers ---
  const handleJwtChange = (val: string) => {
    setJwtInput(val)
    const dec = cryptoDevToolsService.decodeJwt(val)
    setDecodedJwt(dec)
    if (!dec.error) {
      setJwtPayloadDraft(JSON.stringify(dec.payload, null, 2))
      setJwtPayloadError(null)
    }
  }

  const handleComputeHashes = async (text: string, key: string) => {
    const res = await cryptoDevToolsService.computeHashes(text, key)
    setHashes(res)
  }

  const handleRunCodec = (text: string, type: string, mode: 'encode' | 'decode') => {
    setEncodedOutput(mode === 'encode' ? cryptoDevToolsService.encode(type, text) : cryptoDevToolsService.decode(type, text))
  }

  const handleGenerateAllIdentifiers = () => {
    setGeneratedUuid4(cryptoDevToolsService.generateUuidV4())
    setGeneratedUuid7(cryptoDevToolsService.generateUuidV7())
    setGeneratedUlid(cryptoDevToolsService.generateUlid())
    setGeneratedApiKey(cryptoDevToolsService.generateRandomApiKey())
    setGeneratedPassword(cryptoDevToolsService.generateSecurePassword())
  }

  const handleConvertEpoch = (val: string) => {
    setEpochResult(cryptoDevToolsService.convertEpoch(val))
  }

  const handleTransformFormat = (
    input: string,
    from: 'json' | 'yaml' | 'toml' | 'csv',
    to: 'json' | 'yaml' | 'toml' | 'xml' | 'csv'
  ) => {
    setFormatOutput(cryptoDevToolsService.transformFormat(input, from, to))
  }

  const handleGenerateKeyPair = async (type: KeyPairResult['keyType']) => {
    setIsGeneratingKey(true)
    setKeyPairError(null)
    try {
      const kp = await cryptoDevToolsService.generateKeyPairAsync(type)
      setKeyPairResult(kp)
    } catch (err: any) {
      setKeyPairError(err?.message || `Failed to generate ${type} keypair in this Web Crypto runtime.`)
    } finally {
      setIsGeneratingKey(false)
    }
  }

  return (
    <div className="crypto-devtools-root">
      {/* Sub-Header Navigation */}
      <div
        className="crypto-subnav-strip"
        onWheel={(e) => {
          e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'jwt' ? 'active' : ''}`}
          onClick={() => setActiveTab('jwt')}
        >
          <ShieldCheck size={12} />
          <span>JWT Inspector</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'hashes' ? 'active' : ''}`}
          onClick={() => setActiveTab('hashes')}
        >
          <Hash size={12} />
          <span>Hashes & HMAC</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'encoders' ? 'active' : ''}`}
          onClick={() => setActiveTab('encoders')}
        >
          <Binary size={12} />
          <span>Encoders / Decoders</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'generators' ? 'active' : ''}`}
          onClick={() => setActiveTab('generators')}
        >
          <Zap size={12} />
          <span>UUID / Keys</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'epoch' ? 'active' : ''}`}
          onClick={() => setActiveTab('epoch')}
        >
          <Clock size={12} />
          <span>Epoch Time</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'formats' ? 'active' : ''}`}
          onClick={() => setActiveTab('formats')}
        >
          <FileCode size={12} />
          <span>Data Transformers</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'keypair' ? 'active' : ''}`}
          onClick={() => setActiveTab('keypair')}
        >
          <Key size={12} />
          <span>RSA / KeyPair</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'totp' ? 'active' : ''}`}
          onClick={() => setActiveTab('totp')}
        >
          <Clock size={12} />
          <span>TOTP 2FA</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'x509' ? 'active' : ''}`}
          onClick={() => setActiveTab('x509')}
        >
          <ShieldCheck size={12} />
          <span>X.509 Cert</span>
        </button>

        <button
          className={`crypto-nav-btn glass-interactive ${activeTab === 'aes' ? 'active' : ''}`}
          onClick={() => setActiveTab('aes')}
        >
          <Lock size={12} />
          <span>AES-GCM</span>
        </button>
      </div>

      {/* Main Tab Viewport */}
      <div className="crypto-body-viewport">
        {/* TAB 1: JWT INSPECTOR */}
        {activeTab === 'jwt' && (
          <div className="crypto-section jwt-section">
            <div className="section-toolbar">
              <span className="section-label">ENCODED JSON WEB TOKEN</span>
              <button
                className="section-action-btn glass-interactive"
                onClick={() => {
                  const sample = cryptoDevToolsService.generateSampleJwt()
                  handleJwtChange(sample)
                }}
              >
                <Sparkles size={11} /> Generate Sample
              </button>
            </div>

            <textarea
              className="crypto-textarea jwt-raw-input glass-panel"
              value={jwtInput}
              onChange={(e) => {
                handleJwtChange(e.target.value)
                setJwtVerifyResult(null)
              }}
              placeholder="Paste encoded JWT token (eyJhbGciOi...)"
              rows={3}
            />

            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
              <select
                className="crypto-input glass-panel"
                style={{ width: 120, padding: '4px 6px', fontSize: 11 }}
                value={jwtMode}
                onChange={(e) => {
                  setJwtMode(e.target.value as 'hmac' | 'asymmetric')
                  setJwtVerifyResult(null)
                }}
              >
                <option value="hmac">HMAC (HS*)</option>
                <option value="asymmetric">Asymmetric / JWKS</option>
              </select>

              {jwtMode === 'hmac' ? (
                <>
                  <input
                    type="password"
                    className="crypto-input glass-panel"
                    style={{ flex: 1, minWidth: 150, padding: '4px 8px', fontSize: 11 }}
                    placeholder="HMAC Secret for HS256/384/512 sign & verify..."
                    value={jwtSecret}
                    onChange={(e) => setJwtSecret(e.target.value)}
                  />
                  <select
                    className="crypto-input glass-panel"
                    style={{ width: 82, padding: '4px 6px', fontSize: 11 }}
                    value={jwtAlg}
                    onChange={(e) => setJwtAlg(e.target.value as 'HS256' | 'HS384' | 'HS512')}
                    title="HMAC signing algorithm"
                  >
                    <option value="HS256">HS256</option>
                    <option value="HS384">HS384</option>
                    <option value="HS512">HS512</option>
                  </select>
                  <button
                    className="section-action-btn glass-interactive"
                    onClick={async () => {
                      const res = await cryptoDevToolsService.verifyJwtAsync(jwtInput, jwtSecret)
                      setJwtVerifyResult(res)
                    }}
                  >
                    <ShieldCheck size={11} /> Verify Signature
                  </button>
                  <button
                    className="section-action-btn glass-interactive"
                    onClick={async () => {
                      const payload = parseJwtPayloadDraft()
                      if (!payload) return
                      try {
                        const signed = await cryptoDevToolsService.signJwtAsync(payload, jwtSecret, jwtAlg)
                        handleJwtChange(signed)
                        setJwtVerifyResult({ valid: true, algorithm: jwtAlg })
                      } catch (err: any) {
                        setJwtVerifyResult({ valid: false, algorithm: jwtAlg, reason: err?.message || 'Signing failed' })
                      }
                    }}
                  >
                    <Lock size={11} /> Sign {jwtAlg}
                  </button>
                </>
              ) : (
                <>
                  <select
                    className="crypto-input glass-panel"
                    style={{ width: 88, padding: '4px 6px', fontSize: 11 }}
                    value={jwtAsymAlg}
                    onChange={(e) => setJwtAsymAlg(e.target.value as 'RS256' | 'ES256' | 'EdDSA')}
                  >
                    <option value="ES256">ES256</option>
                    <option value="RS256">RS256</option>
                    <option value="EdDSA">EdDSA</option>
                  </select>
                  {keyPairResult && (
                    <button
                      className="section-action-btn glass-interactive"
                      onClick={() => {
                        setJwtPublicOrJwk(keyPairResult.publicKey)
                        setJwtPrivatePem(keyPairResult.privateKey)
                        if (keyPairResult.keyType === 'ECDSA-P256') setJwtAsymAlg('ES256')
                        else if (keyPairResult.keyType === 'Ed25519') setJwtAsymAlg('EdDSA')
                        else setJwtAsymAlg('RS256')
                      }}
                    >
                      <Key size={11} /> Use Generated {keyPairResult.keyType}
                    </button>
                  )}
                  <button
                    className="section-action-btn glass-interactive"
                    onClick={async () => {
                      try {
                        const res = await cryptoDevToolsService.verifyJwtAsymmetricAsync(jwtInput, jwtPublicOrJwk)
                        setJwtVerifyResult(res)
                      } catch (err: any) {
                        setJwtVerifyResult({ valid: false, algorithm: jwtAsymAlg, reason: err?.message || 'Verification failed' })
                      }
                    }}
                  >
                    <ShieldCheck size={11} /> Verify Asymmetric / JWKS
                  </button>
                  <button
                    className="section-action-btn glass-interactive"
                    onClick={async () => {
                      const payload = parseJwtPayloadDraft()
                      if (!payload) return
                      try {
                        const signed = await cryptoDevToolsService.signJwtAsymmetricAsync(payload, jwtPrivatePem, jwtAsymAlg)
                        handleJwtChange(signed)
                        setJwtVerifyResult({ valid: true, algorithm: jwtAsymAlg })
                      } catch (err: any) {
                        setJwtVerifyResult({ valid: false, algorithm: jwtAsymAlg, reason: err?.message || 'Sign failed' })
                      }
                    }}
                  >
                    <Lock size={11} /> Sign {jwtAsymAlg}
                  </button>
                </>
              )}

              {jwtVerifyResult && (
                <span className={`jwt-badge ${jwtVerifyResult.valid ? 'valid' : 'expired'}`}>
                  {jwtVerifyResult.valid
                    ? `✔ Valid ${jwtVerifyResult.algorithm} Signature${jwtVerifyResult.matchedKid ? ` (kid: ${jwtVerifyResult.matchedKid})` : ''}`
                    : `✖ Invalid: ${jwtVerifyResult.reason || 'Mismatch'}`}
                </span>
              )}
            </div>

            {jwtMode === 'asymmetric' && (
              <div className="encoder-io-grid" style={{ marginTop: 6 }}>
                <textarea
                  className="crypto-textarea glass-panel"
                  rows={3}
                  style={{ fontSize: 10.5, fontFamily: 'monospace' }}
                  placeholder="SPKI Public Key PEM (-----BEGIN PUBLIC KEY-----) OR JWK / JWKS JSON ({ keys: [...] }) for Verification..."
                  value={jwtPublicOrJwk}
                  onChange={(e) => setJwtPublicOrJwk(e.target.value)}
                />
                <textarea
                  className="crypto-textarea glass-panel"
                  rows={3}
                  style={{ fontSize: 10.5, fontFamily: 'monospace' }}
                  placeholder="PKCS#8 Private Key PEM (-----BEGIN PRIVATE KEY-----) for Asymmetric Signing..."
                  value={jwtPrivatePem}
                  onChange={(e) => setJwtPrivatePem(e.target.value)}
                />
              </div>
            )}

            {decodedJwt && (
              <div className="jwt-analysis-grid">
                {/* Status Badges */}
                <div className="jwt-status-row">
                  {decodedJwt.error ? (
                    <span className="jwt-badge error">❌ {decodedJwt.error}</span>
                  ) : (
                    <>
                      <span className={`jwt-badge ${decodedJwt.isExpired ? 'expired' : 'valid'}`}>
                        {decodedJwt.isExpired ? '⛔ EXPIRED TOKEN' : '✔ ACTIVE TOKEN'}
                      </span>
                      {decodedJwt.expiresAt && (
                        <span className="jwt-info-chip">
                          Expires: {decodedJwt.expiresAt.toLocaleTimeString()}
                        </span>
                      )}
                      {decodedJwt.subject && (
                        <span className="jwt-info-chip">Sub: {decodedJwt.subject}</span>
                      )}
                    </>
                  )}
                </div>

                {/* Header & Payload Cards */}
                <div className="jwt-cards-container">
                  <div className="jwt-card header-card glass-panel">
                    <div className="jwt-card-header">
                      <span>HEADER: Algorithm & Type</span>
                      <button
                        className="copy-chip"
                        onClick={() => copyToClipboard(JSON.stringify(decodedJwt.header, null, 2), 'jwt-header')}
                      >
                        {copiedKey === 'jwt-header' ? <Check size={10} /> : <Copy size={10} />}
                      </button>
                    </div>
                    <pre className="jwt-json-pre">{JSON.stringify(decodedJwt.header, null, 2)}</pre>
                  </div>

                  <div className="jwt-card payload-card glass-panel">
                    <div className="jwt-card-header">
                      <span>PAYLOAD: Data Claims (Editable)</span>
                      <button
                        className="copy-chip"
                        onClick={() => copyToClipboard(jwtPayloadDraft || JSON.stringify(decodedJwt.payload, null, 2), 'jwt-payload')}
                      >
                        {copiedKey === 'jwt-payload' ? <Check size={10} /> : <Copy size={10} />}
                      </button>
                    </div>
                    <textarea
                      className="crypto-textarea"
                      style={{ width: '100%', minHeight: 110, fontFamily: 'monospace', fontSize: 11, background: 'transparent', border: 'none' }}
                      value={jwtPayloadDraft}
                      onChange={(e) => {
                        setJwtPayloadDraft(e.target.value)
                        setJwtPayloadError(null)
                      }}
                    />
                    {jwtPayloadError && (
                      <div style={{ color: '#FF453A', fontSize: 11, padding: '2px 8px' }}>{jwtPayloadError}</div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: HASHES & HMAC */}
        {activeTab === 'hashes' && (
          <div className="crypto-section hashes-section">
            <div className="input-group">
              <label className="field-label">RAW INPUT TEXT</label>
              <input
                type="text"
                className="crypto-input glass-panel"
                value={hashInput}
                onChange={(e) => {
                  setHashInput(e.target.value)
                  handleComputeHashes(e.target.value, hmacKey)
                }}
                placeholder="Enter string to hash..."
              />
            </div>

            <div className="input-group">
              <label className="field-label">HMAC SECRET KEY (OPTIONAL)</label>
              <input
                type="text"
                className="crypto-input glass-panel"
                value={hmacKey}
                onChange={(e) => {
                  setHmacKey(e.target.value)
                  handleComputeHashes(hashInput, e.target.value)
                }}
                placeholder="Enter HMAC Secret..."
              />
            </div>

            <div className="hashes-results-list">
              {hashes.map((item) => (
                <div key={item.algorithm} className="hash-row-card glass-panel">
                  <div className="hash-meta">
                    <span className="hash-algo-name">{item.algorithm}</span>
                    <span className="hash-latency">{item.latencyMs}ms</span>
                  </div>
                  <div className="hash-value-wrapper">
                    <code className="hash-code">{item.hash}</code>
                    <button
                      className="copy-hash-btn glass-interactive"
                      onClick={() => copyToClipboard(item.hash, item.algorithm)}
                      title="Copy Hash"
                    >
                      {copiedKey === item.algorithm ? <Check size={12} color="#30D158" /> : <Copy size={12} />}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Password KDF Workbench (scrypt / PBKDF2) */}
            <div className="glass-panel" style={{ padding: 10, borderRadius: 8, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="section-label">PASSWORD KDF WORKBENCH (SCRYPT / PBKDF2-SHA512)</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <select
                  className="crypto-input glass-panel"
                  style={{ width: 105, padding: '4px 6px', fontSize: 11 }}
                  value={kdfAlgo}
                  onChange={(e) => setKdfAlgo(e.target.value as 'scrypt' | 'pbkdf2')}
                >
                  <option value="scrypt">scrypt</option>
                  <option value="pbkdf2">PBKDF2</option>
                </select>
                <input
                  type="text"
                  className="crypto-input glass-panel"
                  style={{ flex: 1, minWidth: 140, padding: '4px 8px', fontSize: 11 }}
                  placeholder="Password..."
                  value={kdfPassword}
                  onChange={(e) => setKdfPassword(e.target.value)}
                />
                <input
                  type="text"
                  className="crypto-input glass-panel"
                  style={{ width: 140, padding: '4px 8px', fontSize: 11 }}
                  placeholder="Salt (auto if empty)"
                  value={kdfSalt}
                  onChange={(e) => setKdfSalt(e.target.value)}
                />
                <button
                  className="section-action-btn glass-interactive"
                  onClick={async () => {
                    try {
                      const infra = window.electronAPI?.infra
                      if (infra?.kdfHash) {
                        const res = await infra.kdfHash({ algorithm: kdfAlgo, password: kdfPassword, salt: kdfSalt || undefined })
                        setKdfResult(res)
                        return
                      }
                      // Web Crypto PBKDF2 fallback with cryptographically random salt
                      const randomBytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
                      const autoSalt = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('')
                      const saltStr = kdfSalt || autoSalt
                      const enc = new TextEncoder()
                      const keyMat = await globalThis.crypto.subtle.importKey('raw', enc.encode(kdfPassword), 'PBKDF2', false, ['deriveBits'])
                      const bits = await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(saltStr), iterations: 100000, hash: 'SHA-512' }, keyMat, 512)
                      const hex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('')
                      setKdfResult({ salt: saltStr, hashHex: hex, formatted: `$pbkdf2-sha512$i=100000$${saltStr}$${hex}` })
                    } catch (err: any) {
                      setKdfResult({ error: err?.message || 'KDF derivation failed' })
                    }
                  }}
                >
                  <Zap size={11} /> Derive Key
                </button>
              </div>
              {kdfResult && (
                <div style={{ fontSize: 11, fontFamily: 'monospace', wordBreak: 'break-all' }}>
                  {kdfResult.error ? (
                    <span style={{ color: '#FF453A' }}>{kdfResult.error}</span>
                  ) : (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: '#64D2FF' }}>{kdfResult.formatted}</span>
                      <button className="copy-chip" onClick={() => copyToClipboard(kdfResult.formatted || '', 'kdf-out')}>
                        {copiedKey === 'kdf-out' ? <Check size={10} /> : <Copy size={10} />}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* File Checksum Verifier */}
            <div className="glass-panel" style={{ padding: 10, borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="section-label">FILE INTEGRITY & CHECKSUM VERIFIER (MD5 / SHA-1 / SHA-256 / SHA-512)</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="file"
                  style={{ fontSize: 11, maxWidth: 230 }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    try {
                      const nativePath = (file as any).path as string | undefined
                      if (nativePath && window.electronAPI?.infra?.fileChecksum) {
                        const res = await window.electronAPI.infra.fileChecksum(nativePath)
                        if (res.ok && res.sha256) {
                          setFileChecksumResult({
                            name: file.name,
                            sizeBytes: res.sizeBytes || file.size,
                            md5: res.md5 || '',
                            sha1: res.sha1 || '',
                            sha256: res.sha256,
                            sha512: res.sha512 || '',
                          })
                          return
                        }
                      }
                      const buf = new Uint8Array(await file.arrayBuffer())
                      const c = await cryptoDevToolsService.computeBytesChecksumsAsync(buf)
                      setFileChecksumResult({ name: file.name, ...c })
                    } catch {
                      setFileChecksumResult(null)
                    }
                  }}
                />
                <input
                  type="text"
                  className="crypto-input glass-panel"
                  style={{ flex: 1, minWidth: 160, padding: '4px 8px', fontSize: 11, fontFamily: 'monospace' }}
                  placeholder="Optional expected checksum to verify against..."
                  value={expectedChecksum}
                  onChange={(e) => setExpectedChecksum(e.target.value)}
                />
              </div>
              {fileChecksumResult && (
                <div style={{ fontSize: 10.5, fontFamily: 'monospace', display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ opacity: 0.75 }}>{fileChecksumResult.name} ({fileChecksumResult.sizeBytes} bytes)</div>
                  {(['md5', 'sha1', 'sha256', 'sha512'] as const).map((alg) => {
                    const val = fileChecksumResult[alg]
                    const exp = expectedChecksum.trim().toLowerCase()
                    const matched = exp.length >= 8 && val.toLowerCase() === exp
                    return (
                      <div key={alg} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: matched ? '#30D158' : undefined }}>
                        <span style={{ wordBreak: 'break-all' }}><strong>{alg.toUpperCase()}:</strong> {val} {matched ? '✔ MATCH' : ''}</span>
                        <button className="copy-chip" onClick={() => copyToClipboard(val, `file-${alg}`)}>
                          {copiedKey === `file-${alg}` ? <Check size={10} /> : <Copy size={10} />}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: ENCODERS & DECODERS */}
        {activeTab === 'encoders' && (
          <div className="crypto-section encoders-section">
            <div className="encoder-type-selector">
              {['base64', 'base64url', 'hex', 'url', 'html', 'binary', 'ascii', 'rot13', 'morse'].map((t) => (
                <button
                  key={t}
                  className={`enc-type-pill glass-interactive ${encodeType === t ? 'active' : ''}`}
                  onClick={() => {
                    setEncodeType(t)
                    handleRunCodec(encodeInput, t, encodeMode)
                  }}
                >
                  {t.toUpperCase()}
                </button>
              ))}
            </div>

            <div className="encoder-io-grid">
              <div className="io-box">
                <div className="io-header">
                  <span>{encodeMode === 'encode' ? 'PLAINTEXT INPUT' : `ENCODED INPUT (${encodeType.toUpperCase()})`}</span>
                  <div className="io-actions-right">
                    <button
                      className={`io-action-btn ${encodeMode === 'encode' ? 'active' : ''}`}
                      onClick={() => {
                        setEncodeMode('encode')
                        handleRunCodec(encodeInput, encodeType, 'encode')
                      }}
                    >
                      <Lock size={11} /> Encode
                    </button>
                    <button
                      className={`io-action-btn ${encodeMode === 'decode' ? 'active' : ''}`}
                      onClick={() => {
                        setEncodeMode('decode')
                        handleRunCodec(encodeInput, encodeType, 'decode')
                      }}
                    >
                      <Unlock size={11} /> Decode
                    </button>
                  </div>
                </div>
                <textarea
                  className="crypto-textarea glass-panel"
                  value={encodeInput}
                  placeholder={encodeMode === 'encode' ? 'Enter plaintext to encode...' : `Paste ${encodeType.toUpperCase()} payload to decode...`}
                  onChange={(e) => {
                    setEncodeInput(e.target.value)
                    handleRunCodec(e.target.value, encodeType, encodeMode)
                  }}
                  rows={5}
                />
              </div>

              <div className="io-box">
                <div className="io-header">
                  <span>{encodeMode === 'encode' ? `ENCODED (${encodeType.toUpperCase()})` : 'DECODED PLAINTEXT'}</span>
                  <div className="io-actions-right">
                    <button
                      className="io-action-btn"
                      onClick={() => {
                        const nextMode = encodeMode === 'encode' ? 'decode' : 'encode'
                        const nextInput = encodedOutput
                        setEncodeMode(nextMode)
                        setEncodeInput(nextInput)
                        handleRunCodec(nextInput, encodeType, nextMode)
                      }}
                      title="Move output to input and flip Encode/Decode"
                    >
                      ⇄ Swap
                    </button>
                    <button className="copy-chip" onClick={() => copyToClipboard(encodedOutput, 'enc-out')}>
                      {copiedKey === 'enc-out' ? <Check size={10} /> : <Copy size={10} />}
                    </button>
                  </div>
                </div>
                <textarea className="crypto-textarea glass-panel output" value={encodedOutput} readOnly rows={5} />
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: UUID & KEYS */}
        {activeTab === 'generators' && (
          <div className="crypto-section generators-section">
            <div className="section-toolbar">
              <span className="section-label">CRYPTOGRAPHIC IDENTIFIERS</span>
              <button className="section-action-btn glass-interactive" onClick={handleGenerateAllIdentifiers}>
                <RefreshCw size={11} /> Regenerate All
              </button>
            </div>

            <div className="generator-item-card glass-panel">
              <div className="gen-label-row">
                <span className="gen-title">UUID v4 (Random Cryptographic)</span>
                <button className="copy-chip" onClick={() => copyToClipboard(generatedUuid4, 'uuid4')}>
                  {copiedKey === 'uuid4' ? <Check size={10} /> : <Copy size={10} />}
                </button>
              </div>
              <code className="gen-code">{generatedUuid4}</code>
            </div>

            <div className="generator-item-card glass-panel">
              <div className="gen-label-row">
                <span className="gen-title">UUID v7 (Time-Ordered Monotonic)</span>
                <button className="copy-chip" onClick={() => copyToClipboard(generatedUuid7, 'uuid7')}>
                  {copiedKey === 'uuid7' ? <Check size={10} /> : <Copy size={10} />}
                </button>
              </div>
              <code className="gen-code">{generatedUuid7}</code>
            </div>

            <div className="generator-item-card glass-panel">
              <div className="gen-label-row">
                <span className="gen-title">ULID (Universally Unique Lexicographically Sortable)</span>
                <button className="copy-chip" onClick={() => copyToClipboard(generatedUlid, 'ulid')}>
                  {copiedKey === 'ulid' ? <Check size={10} /> : <Copy size={10} />}
                </button>
              </div>
              <code className="gen-code">{generatedUlid}</code>
            </div>

            <div className="generator-item-card glass-panel">
              <div className="gen-label-row">
                <span className="gen-title">API Secret Key (32-Char High Entropy)</span>
                <button className="copy-chip" onClick={() => copyToClipboard(generatedApiKey, 'apikey')}>
                  {copiedKey === 'apikey' ? <Check size={10} /> : <Copy size={10} />}
                </button>
              </div>
              <code className="gen-code">{generatedApiKey}</code>
            </div>

            <div className="generator-item-card glass-panel">
              <div className="gen-label-row">
                <span className="gen-title">Cryptographic Secure Password</span>
                <button className="copy-chip" onClick={() => copyToClipboard(generatedPassword, 'pwd')}>
                  {copiedKey === 'pwd' ? <Check size={10} /> : <Copy size={10} />}
                </button>
              </div>
              <code className="gen-code">{generatedPassword}</code>
            </div>
          </div>
        )}

        {/* TAB 5: EPOCH TIME MACHINE */}
        {activeTab === 'epoch' && (
          <div className="crypto-section epoch-section">
            <div className="input-group">
              <div className="section-toolbar">
                <label className="field-label">UNIX TIMESTAMP / EPOCH</label>
                <button
                  className="section-action-btn glass-interactive"
                  onClick={() => {
                    const nowSec = Math.floor(Date.now() / 1000).toString()
                    setEpochInput(nowSec)
                    handleConvertEpoch(nowSec)
                  }}
                >
                  <Clock size={11} /> Freeze "Now"
                </button>
              </div>
              <input
                type="text"
                className="crypto-input glass-panel"
                value={epochInput}
                onChange={(e) => {
                  setEpochInput(e.target.value)
                  handleConvertEpoch(e.target.value)
                }}
                placeholder="e.g. 1789500000 or 2026-05-01T12:00:00Z"
              />
            </div>

            {epochResult && (
              <div className="epoch-cards-grid">
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">Seconds (s)</span>
                  <code className="epoch-val">{epochResult.seconds}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">Milliseconds (ms)</span>
                  <code className="epoch-val">{epochResult.milliseconds}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">Microseconds (µs)</span>
                  <code className="epoch-val">{epochResult.microseconds}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">Nanoseconds (ns)</span>
                  <code className="epoch-val">{epochResult.nanoseconds}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">ISO 8601</span>
                  <code className="epoch-val">{epochResult.iso8601}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">UTC Time</span>
                  <code className="epoch-val">{epochResult.utcString}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">Local Time</span>
                  <code className="epoch-val">{epochResult.localString}</code>
                </div>
                <div className="epoch-card glass-panel">
                  <span className="epoch-label">Relative Offset</span>
                  <span className="epoch-relative">{epochResult.relativeTime}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 6: DATA TRANSFORMERS */}
        {activeTab === 'formats' && (
          <div className="crypto-section formats-section">
            <div className="format-controls-row">
              <div className="format-picker">
                <span>From:</span>
                {(['json', 'yaml', 'toml', 'csv'] as const).map((f) => (
                  <button
                    key={f}
                    className={`format-pill ${formatFrom === f ? 'active' : ''}`}
                    onClick={() => {
                      setFormatFrom(f)
                      handleTransformFormat(formatInput, f, formatTo)
                    }}
                  >
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>
              <span className="format-arrow">➔</span>
              <div className="format-picker">
                <span>To:</span>
                {(['json', 'yaml', 'toml', 'xml', 'csv'] as const).map((f) => (
                  <button
                    key={f}
                    className={`format-pill ${formatTo === f ? 'active' : ''}`}
                    onClick={() => {
                      setFormatTo(f)
                      handleTransformFormat(formatInput, formatFrom, f)
                    }}
                  >
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="encoder-io-grid">
              <div className="io-box">
                <div className="io-header">
                  <span>INPUT ({formatFrom.toUpperCase()})</span>
                </div>
                <textarea
                  className="crypto-textarea glass-panel"
                  value={formatInput}
                  onChange={(e) => {
                    setFormatInput(e.target.value)
                    handleTransformFormat(e.target.value, formatFrom, formatTo)
                  }}
                  rows={7}
                />
              </div>

              <div className="io-box">
                <div className="io-header">
                  <span>OUTPUT ({formatTo.toUpperCase()})</span>
                  <button className="copy-chip" onClick={() => copyToClipboard(formatOutput, 'format-out')}>
                    {copiedKey === 'format-out' ? <Check size={10} /> : <Copy size={10} />}
                  </button>
                </div>
                <textarea className="crypto-textarea glass-panel output" value={formatOutput} readOnly rows={7} />
              </div>
            </div>
          </div>
        )}

        {/* TAB 7: KEYPAIR GENERATOR */}
        {activeTab === 'keypair' && (
          <div className="crypto-section keypair-section">
            <div className="section-toolbar">
              <div className="keypair-type-picker">
                {(['RSA-2048', 'RSA-4096', 'ECDSA-P256', 'Ed25519'] as const).map((k) => (
                  <button
                    key={k}
                    className={`format-pill ${keyPairType === k ? 'active' : ''}`}
                    onClick={() => {
                      setKeyPairType(k)
                      handleGenerateKeyPair(k)
                    }}
                  >
                    {k}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  className="section-action-btn glass-interactive"
                  disabled={!keyPairResult}
                  onClick={async () => {
                    if (!keyPairResult) return
                    try {
                      const exported = await cryptoDevToolsService.exportPublicKeyAsJwkAsync(
                        keyPairResult.publicKey,
                        keyPairResult.keyType
                      )
                      setJwkExportText(JSON.stringify(exported.jwks, null, 2))
                    } catch (err: any) {
                      setJwkExportText(`JWK export failed: ${err?.message || 'Unsupported key format'}`)
                    }
                  }}
                >
                  <FileCode size={11} /> Export JWKS
                </button>
                <button
                  className="section-action-btn glass-interactive"
                  disabled={isGeneratingKey}
                  onClick={() => {
                    setJwkExportText('')
                    void handleGenerateKeyPair(keyPairType)
                  }}
                >
                  <RefreshCw size={11} className={isGeneratingKey ? 'animate-spin' : ''} /> {isGeneratingKey ? 'Generating...' : 'Generate Keypair'}
                </button>
              </div>
            </div>

            {keyPairResult?.fingerprint && (
              <div style={{ fontSize: 10.5, fontFamily: 'monospace', opacity: 0.85, color: '#64D2FF' }}>
                Fingerprint: {keyPairResult.fingerprint}
              </div>
            )}

            {keyPairError && (
              <div className="glass-panel" style={{ padding: 10, color: '#FF453A', fontSize: 11, marginBottom: 8 }}>
                {keyPairError}
              </div>
            )}

            {jwkExportText && (
              <div className="key-box glass-panel">
                <div className="io-header">
                  <span>PUBLIC JWKS (RFC 7517)</span>
                  <button className="copy-chip" onClick={() => copyToClipboard(jwkExportText, 'jwks-out')}>
                    {copiedKey === 'jwks-out' ? <Check size={10} /> : <Copy size={10} />}
                  </button>
                </div>
                <pre className="key-pre">{jwkExportText}</pre>
              </div>
            )}

            {keyPairResult && (
              <div className="keypair-display-grid">
                <div className="key-box glass-panel">
                  <div className="io-header">
                    <span>PUBLIC KEY ({keyPairResult.keyType})</span>
                    <button className="copy-chip" onClick={() => copyToClipboard(keyPairResult.publicKey, 'pubkey')}>
                      {copiedKey === 'pubkey' ? <Check size={10} /> : <Copy size={10} />}
                    </button>
                  </div>
                  <pre className="key-pre">{keyPairResult.publicKey}</pre>
                </div>

                <div className="key-box glass-panel">
                  <div className="io-header">
                    <span>PRIVATE KEY ({keyPairResult.keyType})</span>
                    <button className="copy-chip" onClick={() => copyToClipboard(keyPairResult.privateKey, 'privkey')}>
                      {copiedKey === 'privkey' ? <Check size={10} /> : <Copy size={10} />}
                    </button>
                  </div>
                  <pre className="key-pre">{keyPairResult.privateKey}</pre>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 8: RFC 6238 TOTP 2FA AUTHENTICATOR */}
        {activeTab === 'totp' && (
          <div className="crypto-section" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span className="section-label">RFC 6238 TOTP AUTHENTICATOR (WEB CRYPTO HMAC-SHA1)</span>
            <input
              type="text"
              className="crypto-input glass-panel"
              style={{ padding: '6px 10px', fontFamily: 'monospace' }}
              value={totpSecret}
              onChange={(e) => setTotpSecret(e.target.value)}
              placeholder="Base32 Secret (e.g. JBSWY3DPEHPK3PXP)"
            />
            {totpData && (
              <div className="glass-panel" style={{ padding: 14, borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: '0.18em', fontFamily: 'monospace', color: '#30D158' }}>
                      {totpData.code.slice(0, 3)} {totpData.code.slice(3)}
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
                      Refreshes in {totpData.remainingSeconds}s • 30s period • SHA-1
                    </div>
                  </div>
                  <button className="section-action-btn glass-interactive" onClick={() => copyToClipboard(totpData.code, 'totp')}>
                    {copiedKey === 'totp' ? <Check size={12} /> : <Copy size={12} />} Copy Code
                  </button>
                </div>
                <div style={{ height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                  <div style={{ width: `${(totpData.remainingSeconds / 30) * 100}%`, height: '100%', background: totpData.remainingSeconds <= 5 ? '#FF9F0A' : '#30D158', transition: 'width 0.3s linear' }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10.5, fontFamily: 'monospace', opacity: 0.85, wordBreak: 'break-all' }}>
                  <span>{totpData.uri}</span>
                  <button className="copy-chip" onClick={() => copyToClipboard(totpData.uri, 'totp-uri')} title="Copy otpauth:// URI">
                    {copiedKey === 'totp-uri' ? <Check size={10} /> : <Copy size={10} />}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 9: X.509 ASN.1 DER & LIVE TLS INSPECTOR */}
        {activeTab === 'x509' && (
          <div className="crypto-section" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="glass-panel" style={{ padding: 8, borderRadius: 8, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="section-label">LIVE TLS PROBE:</span>
              <input
                type="text"
                className="crypto-input glass-panel"
                style={{ flex: 1, minWidth: 140, padding: '4px 8px', fontSize: 11 }}
                value={tlsHost}
                onChange={(e) => setTlsHost(e.target.value)}
                placeholder="Hostname (e.g. github.com)"
              />
              <input
                type="number"
                className="crypto-input glass-panel"
                style={{ width: 68, padding: '4px 6px', fontSize: 11 }}
                value={tlsPort}
                onChange={(e) => setTlsPort(Number(e.target.value) || 443)}
              />
              <button
                className="section-action-btn glass-interactive"
                disabled={isProbingTls || !tlsHost.trim()}
                onClick={async () => {
                  const infra = window.electronAPI?.infra
                  if (!infra?.tlsInspect) {
                    setTlsProbeResult({ ok: false, error: 'Live TLS handshake requires Electron desktop runtime.' })
                    return
                  }
                  setIsProbingTls(true)
                  try {
                    const res = await infra.tlsInspect({ host: tlsHost.trim(), port: tlsPort })
                    setTlsProbeResult(res)
                  } finally {
                    setIsProbingTls(false)
                  }
                }}
              >
                <ShieldCheck size={11} /> {isProbingTls ? 'Probing...' : 'Inspect Remote TLS'}
              </button>
            </div>
            {tlsProbeResult && (
              <div className="glass-panel" style={{ padding: 10, borderRadius: 8, fontSize: 11, fontFamily: 'monospace', display: 'flex', flexDirection: 'column', gap: 3 }}>
                {!tlsProbeResult.ok ? (
                  <div style={{ color: '#FF453A' }}>TLS Probe Error: {tlsProbeResult.error}</div>
                ) : (
                  <>
                    <div><strong>Endpoint:</strong> {tlsHost}:{tlsPort} • <strong>Protocol:</strong> {tlsProbeResult.info.protocol} • <strong>Authorized:</strong> {tlsProbeResult.info.authorized ? 'Yes ✔' : `No (${tlsProbeResult.info.authorizationError || 'Self-signed/Untrusted'})`}</div>
                    <div><strong>Subject:</strong> {JSON.stringify(tlsProbeResult.info.subject)}</div>
                    <div><strong>Issuer:</strong> {JSON.stringify(tlsProbeResult.info.issuer)}</div>
                    <div><strong>Validity:</strong> {tlsProbeResult.info.validFrom} → {tlsProbeResult.info.validTo}</div>
                    <div><strong>SANs:</strong> {tlsProbeResult.info.subjectaltname || 'None'}</div>
                    <div style={{ wordBreak: 'break-all' }}><strong>SHA-256:</strong> {tlsProbeResult.info.fingerprint256}</div>
                  </>
                )}
              </div>
            )}

            <div className="section-toolbar">
              <span className="section-label">X.509 / CSR PEM INSPECTOR (ASN.1 DER)</span>
              <button
                className="section-action-btn glass-interactive"
                onClick={() => setX509Result(cryptoDevToolsService.inspectCertificate(x509Pem))}
              >
                <ShieldCheck size={11} /> Inspect PEM
              </button>
            </div>
            <textarea
              className="crypto-textarea glass-panel"
              rows={5}
              placeholder="-----BEGIN CERTIFICATE-----&#10;MII...&#10;-----END CERTIFICATE-----"
              value={x509Pem}
              onChange={(e) => {
                setX509Pem(e.target.value)
                if (e.target.value.trim()) setX509Result(cryptoDevToolsService.inspectCertificate(e.target.value))
              }}
            />
            {x509Result && (
              <div className="glass-panel" style={{ padding: 10, borderRadius: 8, fontSize: 11, fontFamily: 'monospace', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {x509Result.warning && (
                  <div style={{ color: '#FFD60A', fontFamily: 'var(--font-ui)', fontWeight: 600 }}>⚠ {x509Result.warning}</div>
                )}
                <div><strong>Valid PEM:</strong> {x509Result.isValid ? 'Yes' : 'No'} | <strong>Mode:</strong> {x509Result.parsedMode || 'der'} | <strong>Expired:</strong> {x509Result.isExpired ? 'Yes' : `No (${x509Result.daysRemaining}d left)`}</div>
                <div><strong>Subject:</strong> {JSON.stringify(x509Result.subject)}</div>
                <div><strong>Issuer:</strong> {JSON.stringify(x509Result.issuer)}</div>
                <div><strong>Validity:</strong> {x509Result.validFrom} → {x509Result.validTo}</div>
                <div><strong>Algorithm:</strong> {x509Result.algorithm}</div>
                <div><strong>Serial:</strong> {x509Result.serialNumber}</div>
                <div><strong>SANs:</strong> {x509Result.san.join(', ') || 'None'}</div>
                <div style={{ wordBreak: 'break-all' }}><strong>SHA-256:</strong> {x509Result.fingerprintSha256}</div>
              </div>
            )}
          </div>
        )}

        {/* TAB 10: AES-256-GCM ENCRYPT / DECRYPT */}
        {activeTab === 'aes' && (
          <div className="crypto-section" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="section-label">AES-256-GCM AUTHENTICATED ENCRYPTION (PBKDF2-SHA256)</span>
            <input
              type="password"
              className="crypto-input glass-panel"
              style={{ padding: '6px 10px' }}
              placeholder="Master Passphrase..."
              value={aesPassphrase}
              onChange={(e) => setAesPassphrase(e.target.value)}
            />
            <textarea
              className="crypto-textarea glass-panel"
              rows={4}
              placeholder="Plaintext (for Encrypt) or Base64 Ciphertext (for Decrypt)..."
              value={aesInput}
              onChange={(e) => setAesInput(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="section-action-btn glass-interactive"
                onClick={async () => {
                  try {
                    setAesError(null)
                    setAesOutput(await cryptoDevToolsService.aesEncryptAsync(aesInput, aesPassphrase))
                  } catch (err: any) {
                    setAesError(err?.message || 'Encryption failed')
                  }
                }}
              >
                <Lock size={11} /> Encrypt
              </button>
              <button
                className="section-action-btn glass-interactive"
                onClick={async () => {
                  try {
                    setAesError(null)
                    setAesOutput(await cryptoDevToolsService.aesDecryptAsync(aesInput, aesPassphrase))
                  } catch (err: any) {
                    setAesError(err?.message || 'Decryption failed (wrong passphrase or corrupted ciphertext)')
                  }
                }}
              >
                <Unlock size={11} /> Decrypt
              </button>
              {aesOutput && (
                <button className="section-action-btn glass-interactive" onClick={() => copyToClipboard(aesOutput, 'aes-out')}>
                  {copiedKey === 'aes-out' ? <Check size={11} /> : <Copy size={11} />} Copy Result
                </button>
              )}
            </div>
            {aesError && <div style={{ color: '#FF453A', fontSize: 11 }}>{aesError}</div>}
            <textarea className="crypto-textarea glass-panel output" rows={4} value={aesOutput} readOnly />
          </div>
        )}
      </div>

    </div>
  )
}
