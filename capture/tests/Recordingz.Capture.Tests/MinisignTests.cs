using System.Text;
using Org.BouncyCastle.Crypto.Digests;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;
using Recordingz.Capture.App;

namespace Recordingz.Capture.Tests;

public class MinisignTests
{
    // Made by `tauri signer generate --ci -p ""` and `tauri signer sign` (tauri-cli 2.12) with a throwaway key that
    // signs nothing else: proves the format the release workflow writes is the one the updater reads.
    private const string TauriPub = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEU3Mjg5NkRENDUwRTAzQTEKUldTaEF3NUYzWllvNThmWmxrNE13WjA5UUNCUWJsUS8zTWNxQU1MQUNoK3J6M0JmWURWcC9zcWQK";
    private const string TauriSig = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTaEF3NUYzWllvNTRCT0FpUno0R1BLRVY4WVdwdU9qbnczQVJ4NnFPTVlQTTU4bFB5dC9nSlBTVVNRcDhCWnk5bjhpaWVRYlVPZWdMYzdvWlBROGFwdFQramk3emlPekFJPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2MzAyMTM2CWZpbGU6ZGF0YS5iaW4KaUF2T1N3OUk0bU0yTmlLODBjaW5Cd21HZVB4TkNpK2w2Qm9CbStOMEhyUmFwbmozYXNRakNLcUozL0FTUUlMMHYwS1hGWHJEaHhET05lRGFWNWp3QUE9PQo=";
    private static readonly byte[] TauriData = Encoding.ASCII.GetBytes("recordingz signature test file\n");

    private static string? Check(byte[] data, string sig, string pub) =>
        Minisign.Verify(new MemoryStream(data), sig, Minisign.ParsePublicKey(pub));

    [Fact]
    public void A_signature_made_by_tauri_signer_is_valid()
    {
        Assert.Null(Check(TauriData, TauriSig, TauriPub));
        // the .pub and .sig as plain minisign text (tauri's base64 unwrapped) read the same
        var pubText = Encoding.UTF8.GetString(Convert.FromBase64String(TauriPub));
        var sigText = Encoding.UTF8.GetString(Convert.FromBase64String(TauriSig));
        Assert.Null(Check(TauriData, sigText, pubText));
        Assert.Null(Check(TauriData, sigText, pubText.Split('\n')[1]));  // the bare key line, as the app embeds it
    }

    [Fact]
    public void A_changed_file_is_refused()
    {
        var changed = (byte[])TauriData.Clone();
        changed[0] ^= 1;
        Assert.Equal("the signature does not match the file", Check(changed, TauriSig, TauriPub));
        Assert.NotNull(Check([.. TauriData, 0], TauriSig, TauriPub));
    }

    [Fact]
    public void Another_key_is_refused_also_with_the_same_key_id()
    {
        var other = TestKey.New();
        Assert.Equal("signed with another key", Check(TauriData, other.Sign(TauriData), TauriPub));
        // a forged key that claims the right id is caught by the signature itself
        var tauriId = Minisign.ParsePublicKey(TauriPub).KeyId;
        var forged = TestKey.New(tauriId);
        Assert.Equal("the signature does not match the file", Check(TauriData, forged.Sign(TauriData), TauriPub));
    }

    [Fact]
    public void A_changed_trusted_comment_or_a_broken_signature_is_refused()
    {
        var key = TestKey.New();
        var sig = key.Sign(TauriData);
        Assert.Null(Check(TauriData, sig, key.Pub));
        Assert.Equal("the signature's trusted comment was changed",
                     Check(TauriData, sig.Replace("file:test.msi", "file:other.msi"), key.Pub));
        Assert.Equal("the signature cannot be read", Check(TauriData, "untrusted comment: x\nnot base64\n", key.Pub));
        Assert.Equal("the signature cannot be read", Check(TauriData, "", key.Pub));
        Assert.Equal("only prehashed (ED) signatures are accepted", Check(TauriData, key.Sign(TauriData, legacy: true), key.Pub));
        Assert.Throws<FormatException>(() => Minisign.ParsePublicKey("untrusted comment: x\nAAAA\n"));
    }

    /// <summary>A minisign key made here, to sign test files the way minisign and tauri do.</summary>
    internal sealed class TestKey
    {
        private readonly Ed25519PrivateKeyParameters _priv;
        private readonly byte[] _id;
        public string Pub { get; }
        public Minisign.PublicKey Parsed => Minisign.ParsePublicKey(Pub);

        private TestKey(Ed25519PrivateKeyParameters priv, byte[] id)
        {
            _priv = priv;
            _id = id;
            Pub = "untrusted comment: minisign public key\n" +
                  Convert.ToBase64String([(byte)'E', (byte)'d', .. id, .. priv.GeneratePublicKey().GetEncoded()]) + "\n";
        }

        public static TestKey New(byte[]? id = null) =>
            new(new Ed25519PrivateKeyParameters(new SecureRandom()), id ?? Guid.NewGuid().ToByteArray()[..8]);

        public string Sign(byte[] data, bool legacy = false)
        {
            byte[] message = data;
            if (!legacy)
            {
                var d = new Blake2bDigest(512);
                d.BlockUpdate(data, 0, data.Length);
                message = new byte[64];
                d.DoFinal(message, 0);
            }
            var sig = Ed(message);
            const string comment = "timestamp:1796302136\tfile:test.msi";
            var global = Ed([.. sig, .. Encoding.UTF8.GetBytes(comment)]);
            byte[] blob = [(byte)'E', (byte)(legacy ? 'd' : 'D'), .. _id, .. sig];
            return $"untrusted comment: signature from test key\n{Convert.ToBase64String(blob)}\n" +
                   $"trusted comment: {comment}\n{Convert.ToBase64String(global)}\n";
        }

        private byte[] Ed(byte[] message)
        {
            var s = new Ed25519Signer();
            s.Init(true, _priv);
            s.BlockUpdate(message, 0, message.Length);
            return s.GenerateSignature();
        }
    }
}
