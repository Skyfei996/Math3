# Ephemeral TLS identity. Nothing is installed in a Windows certificate store.
$ErrorActionPreference = 'Stop'
$rsa = [System.Security.Cryptography.RSACng]::new(2048)
try {
    $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=Math3', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256,
        [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $now = [DateTimeOffset]::UtcNow
    $cert = $request.CreateSelfSigned($now.AddMinutes(-10), $now.AddDays(30))
    try {
        [Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx))
        $cert.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256)
    } finally { $cert.Dispose() }
} finally { $rsa.Dispose() }
