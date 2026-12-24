// Configurazione Firebase del nuovo progetto gratuito
// «NOE Rieti 210 Nuova» (piano Spark, account noerietiapp@gmail.com).
// Questi valori non sono password: la sicurezza è data da
// Firebase Auth e dalle regole in firestore.rules.
export const firebaseConfig = {
  apiKey: "AIzaSyDhYCaOZngOcg47A1SugXx7Kz_wTpVRswQ",
  authDomain: "noe-rieti-210-nuova.firebaseapp.com",
  projectId: "noe-rieti-210-nuova",
  storageBucket: "noe-rieti-210-nuova.firebasestorage.app",
  messagingSenderId: "460308406509",
  appId: "1:460308406509:web:723df1aafae9a6a00dace4"
};
export const configPronta = !Object.values(firebaseConfig).some(v => String(v).includes('DA_SOSTITUIRE'));
