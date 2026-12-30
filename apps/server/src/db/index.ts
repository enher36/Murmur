import { Proxies } from "./proxies.js";
import { Asr } from "./asr.js";
import { Translations } from "./translations.js";
import { connect } from "./base.js";
import { Accounts, Sources } from "./accounts.js";
import { Library } from "./library.js";
import { Personal } from "./personal.js";
import { Metadata } from "./metadata.js";
export async function openDatabase(file = ":memory:") {
  const db = await connect(file);
  return {
    proxies: new Proxies(db),
    asr: new Asr(db),
    translations: new Translations(db),
    accounts: new Accounts(db),
    sources: new Sources(db),
    library: new Library(db),
    metadata: new Metadata(db),
    personal: new Personal(db),
    close: () => db.close(),
  };
}
