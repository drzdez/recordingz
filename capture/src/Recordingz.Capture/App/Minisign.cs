using System.Text;
using Org.BouncyCastle.Crypto.Digests;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace Recordingz.Capture.App;

/// <summary>
/// Verifies minisign signatures, the format `tauri signer sign` writes (the release workflow signs the MSI with the
/// suite's key, installer: recordingz-&lt;ver&gt;-x64.msi.sig). Only the prehashed form ("ED": Ed25519 over the
/// BLAKE2b-512 of the file, so a large MSI is streamed) is accepted, and the trusted comment must be signed too.
/// Format: https://jedisct1.github.io/minisign/ – public key = base64("Ed" | key id (8) | Ed25519 key (32));
/// signature file = untrusted comment, base64("ED" | key id (8) | signature (64)), trusted comment, base64(global
/// signature (64) over signature | trusted comment). Tauri wraps both files once more in base64; both forms are read.
/// </summary>
public static class Minisign
{
    /// <summary>A public key: its id (to match the signature's) and the Ed25519 key.</summary>
    public sealed record PublicKey(byte[] KeyId, byte[] Key);

    /// <summary>The key from the .pub file's text, its base64 line, or tauri's base64 of the whole file.</summary>
    public static PublicKey ParsePublicKey(string text)
    {
        var line = KeyLines(text)[^1];
        var raw = Convert.FromBase64String(line);
        if (raw.Length != 42 || raw[0] != 'E' || raw[1] != 'd')
            throw new FormatException("not a minisign Ed25519 public key");
        return new PublicKey(raw[2..10], raw[10..42]);
    }

    /// <summary>Null when <paramref name="file"/> carries a valid signature by <paramref name="key"/>, else why not.</summary>
    public static string? Verify(Stream file, string signature, PublicKey key)
    {
        string[] lines;
        try
        {
            lines = KeyLines(signature);
        }
        catch (FormatException)
        {
            return "the signature cannot be read";
        }
        if (lines.Length < 3 || !lines[1].StartsWith("trusted comment: ", StringComparison.Ordinal))
            return "the signature cannot be read";
        byte[] sig, global;
        try
        {
            sig = Convert.FromBase64String(lines[0]);
            global = Convert.FromBase64String(lines[2]);
        }
        catch (FormatException)
        {
            return "the signature cannot be read";
        }
        if (sig.Length != 74 || global.Length != 64)
            return "the signature cannot be read";
        if (sig[0] != 'E' || sig[1] != 'D')
            return "only prehashed (ED) signatures are accepted";
        if (!sig.AsSpan(2, 8).SequenceEqual(key.KeyId))
            return "signed with another key";

        var digest = new Blake2bDigest(512);
        var buf = new byte[81920];
        int n;
        while ((n = file.Read(buf, 0, buf.Length)) > 0)
            digest.BlockUpdate(buf, 0, n);
        var hash = new byte[64];
        digest.DoFinal(hash, 0);
        if (!Ed25519(key.Key, hash, sig[10..74]))
            return "the signature does not match the file";

        var comment = Encoding.UTF8.GetBytes(lines[1]["trusted comment: ".Length..]);
        if (!Ed25519(key.Key, [.. sig[10..74], .. comment], global))
            return "the signature's trusted comment was changed";
        return null;
    }

    /// <summary>The non-comment lines (base64 data, the trusted comment) of a minisign file, unwrapping tauri's base64.</summary>
    private static string[] KeyLines(string text)
    {
        text = text.Trim();
        if (!text.Contains("untrusted comment:", StringComparison.Ordinal) && !text.StartsWith("RW", StringComparison.Ordinal))
            text = Encoding.UTF8.GetString(Convert.FromBase64String(text)).Trim();  // tauri's form
        var lines = text.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0)
            .Where(l => !l.StartsWith("untrusted comment:", StringComparison.Ordinal)).ToArray();
        if (lines.Length == 0)
            throw new FormatException("empty");
        return lines;
    }

    private static bool Ed25519(byte[] key, byte[] message, byte[] signature)
    {
        var v = new Ed25519Signer();
        v.Init(false, new Ed25519PublicKeyParameters(key, 0));
        v.BlockUpdate(message, 0, message.Length);
        return v.VerifySignature(signature);
    }
}
