// Tests your gateway key with one real lookup. It only reads.
// Build first (npm run build), then for example:
//   GATEWAY=myfatoorah KEY=your_test_key COUNTRY=TEST node examples/check-key.mjs 6100200
//   GATEWAY=telr STORE=1234 KEY=your_auth_key node examples/check-key.mjs THE_ORDER_REF
//   GATEWAY=stripe KEY=rk_test_... node examples/check-key.mjs pi_...
import { myfatoorah, stripe, telr } from 'payment-detective';

const { GATEWAY, KEY, COUNTRY = 'TEST', STORE, LIVE } = process.env;
const id = process.argv[2];
try {
  if (!id) throw new Error('Add a payment id at the end. The examples are at the top of this file.');
  const make = {
    stripe: () => stripe({ apiKey: KEY }),
    myfatoorah: () => myfatoorah({ apiKey: KEY, country: COUNTRY }),
    telr: () => telr({ storeId: STORE, authKey: KEY, test: LIVE !== '1' }),
  }[GATEWAY];
  if (!make) throw new Error('Set GATEWAY to stripe, myfatoorah or telr.');
  console.log('It works. This is all the tool keeps:', await make().lookup(id));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
