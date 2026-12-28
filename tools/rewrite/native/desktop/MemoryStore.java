package space.tcymc.astering;

import java.io.InputStream;
import java.io.OutputStream;
import java.security.*;
import java.security.cert.Certificate;
import java.util.*;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** Storage-only JVM substitute. Every key is generated here and lives only until JVM exit. */
public final class MemoryStore extends KeyStoreSpi {
    private static final Map<String, SecretKey> keys = new HashMap<>();
    static void enable() {
        if (Security.getProvider("AndroidKeyStore") != null) throw new IllegalStateException();
        var provider = new Provider("AndroidKeyStore", "1.0", "Synthetic in-memory test store") {};
        provider.put("KeyStore.AndroidKeyStore", MemoryStore.class.getName());
        assert Security.addProvider(provider) > 0;
    }

    static SecretKey seed(String alias) throws Exception {
        var key = KeyGenerator.getInstance("AES").generateKey();
        keys.put(alias, key);
        return key;
    }
    @Override public Key engineGetKey(String alias, char[] password) { return keys.get(alias); }
    @Override public boolean engineContainsAlias(String alias) { return keys.containsKey(alias); }
    @Override public void engineDeleteEntry(String alias) { keys.remove(alias); }
    @Override public void engineLoad(InputStream in, char[] password) { assert in == null; }
    @Override public int engineSize() { return keys.size(); }
    @Override public Enumeration<String> engineAliases() { return Collections.enumeration(keys.keySet()); }
    @Override public boolean engineIsKeyEntry(String alias) { return keys.containsKey(alias); }
    @Override public boolean engineIsCertificateEntry(String alias) { return false; }
    @Override public String engineGetCertificateAlias(Certificate cert) { throw new AssertionError(); }
    @Override public Certificate engineGetCertificate(String alias) { throw new AssertionError(); }
    @Override public Certificate[] engineGetCertificateChain(String alias) { throw new AssertionError(); }
    @Override public Date engineGetCreationDate(String alias) { throw new AssertionError(); }
    @Override public void engineSetCertificateEntry(String a, Certificate b) { throw new AssertionError(); }
    @Override public void engineSetKeyEntry(String a, Key b, char[] c, Certificate[] d) { throw new AssertionError(); }
    @Override public void engineSetKeyEntry(String a, byte[] b, Certificate[] c) { throw new AssertionError(); }
    @Override public void engineStore(OutputStream out, char[] password) { throw new AssertionError(); }
}
