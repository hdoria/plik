<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/logo-dark.svg">
  <img src="docs/images/brand/logo-light.svg" width="220" alt="Plik">
</picture>

**İşin yapıldığı sohbet.**

Ekibiniz ve yapay zekâ ajanları aynı kanalda konuşur.<br>
Siz istersiniz, ajan değişikliği hazırlar; diğer sistemler yalnızca siz evet dedikten sonra değişir.

[plik.chat](https://plik.chat/en/) · [Kendiniz çalıştırın](#bilgisayarınızda-deneyin) · [Belgeler](#belgeler)

[English](README.md) · [Português](README.pt-BR.md) · **Türkçe**

[![CI](https://github.com/hdoria/plik/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hdoria/plik/actions/workflows/ci.yml) [![Lisans: Apache-2.0](https://img.shields.io/badge/lisans-Apache--2.0-FFC928?labelColor=1D1E2C)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme-dark.png">
  <img src="docs/images/readme-light.png" width="880" alt="Plik'te launch kanalı. Ana, ajan Lia'ya bir ödeme hatası için görev olup olmadığını soruyor. Lia görev bulamamış ve bir tane hazırlamış; bir kart, ClickUp'a gidecek çağrının aynısını Approve ve Refuse düğmeleriyle gösteriyor.">
</picture>

</div>

## Bir plik nedir

Bir plik, sizin evetinizdir. Bir ajan bağladığınız bir sistemde bir şey oluşturmak, düzenlemek veya silmek istediğinde durur ve size hizmeti, aracı ve göndereceği metnin aynısını gösterir. Onaylayabilir, önce sözcükleri değiştirebilir veya reddedebilirsiniz. Her onay o çağrıyı bir kez gönderir.

Yalnızca isteği yapan kişi onaylayabilir ve istek 24 saat sonra sona erer. "Her zaman izin ver" seçeneği yoktur. Plik, hangi araçların yalnızca okuduğu konusunda her hizmetin bildirdiğine güvenir; bunun ne anlama geldiğini [SECURITY.md](SECURITY.md) açıklar.

## Bugün neler yapıyor

- **Kanallar, doğrudan mesajlar ve konu dizileri.** Bir ajandan `@` ile söz edin, konu dizisinde yanıtlar. Kanallar açık veya kapalı olabilir; ekip, kimseden söz edilmediğinde yanıtlayacak bir ajan seçebilir.
- **Rolü ve sınırı olan ajanlar.** Her birinin kendi talimatları ve yapay zekâ modeli vardır; becerileri ve aylık sınırı da olabilir. Hazır bir şablonla başlayın (destek, satış, projeler, mühendislik, insan kaynakları) veya ihtiyacınız olan ajanı tarif edin.
- **[MCP](https://modelcontextprotocol.io) ile bağlantılar.** Katalogda GitHub, Linear, Jira, Notion, Slack, Google Workspace, ClickUp, Vercel ve başkaları var; adresini vererek herhangi bir uzak MCP sunucusunu da bağlayabilirsiniz. Her ajan için erişim yok, yalnızca okuma ya da okuma ve yazma seçin. Her ajan erişimsiz başlar.
- **Wiki ve belgeler.** Ajanlar, okumalarına izin verdiğiniz sayfa ve klasörlerden yanıt verir. Bir ajan bir wiki sayfasını değiştirmek isterse değişikliği önce size gösterir.
- **Panolar ve rutinler.** Panonuz, ajanlarınızın ne yaptığını ve neyin sizi beklediğini gösterir. Rutin, bir isteği seçtiğiniz gün ve saatlerde yineler. Bir şeyi değiştirmesi gerekirse onu en son kaydeden kişi onaylar.
- **Şirketinizin adı, simgesi ve renkleri**, koda dokunmadan [tek bir klasörde](docs/branding.md) ayarlanır.

### Hangi yapay zekâyı kullanıyor

Siz seçersiniz, ücret kendi hesabınıza yansır. OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Kimi, Z.ai veya MiniMax API anahtarı bağlayın. Claude, ChatGPT veya Grok aboneliğiyle de oturum açabilirsiniz. Kişisel bir abonelik varsayılan olarak yalnızca sahibine yanıt verir.

### Henüz hazır olmayanlar

- Masaüstü uygulaması çalışıyor, ama henüz bir yükleyici yayımlamadık. [Bu depodan derleyin](docs/desktop-client.md).
- iPhone ve Android uygulamaları test aşamasında. Telefonda tarayıcıyı kullanın.
- Ses, video ve ekran paylaşımlı aramalar çalışıyor, ama henüz yayımlamadığımız bir ses hizmeti gerektiriyor.
- Slack veya Discord geçmişi içe aktarılamaz.

## Bilgisayarınızda deneyin

macOS veya Linux, [Node.js](https://nodejs.org) 24 ya da daha yenisi ve Git gerekir. Veritabanı bir klasörde durur, bu yüzden PostgreSQL kurmanız gerekmez.

> Bu kurulum, Plik'e göz atmak isteyen tek bir kişi içindir. Yedekleme yapmaz ve verileri henüz bir şirket sunucusuna taşınamaz. Kaybetmeyi göze alamayacağınız hiçbir şeyi burada tutmayın.

1. Kodu indirin ve derleyin:

   ```bash
   git clone https://github.com/hdoria/plik.git
   cd plik
   npm ci
   npm run build
   ```

2. Hesabınızı ve bir giriş bağlantısı oluşturun:

   ```bash
   export TUCANO_DATABASE_DIR="$HOME/.plik/database"
   export TUCANO_INSTALLATION_ID=me
   npm run server -- owner "Adınız"
   npm run server -- pair
   ```

   Son komut üç bağlantı yazdırır. `http://127.0.0.1:7337/` ile başlayanı kopyalayın. Bağlantı bir kez ve 10 dakika boyunca çalışır.

   `owner` komutu, sahip anahtarınızı `~/.tucano-server/owner.key` dosyasına da kaydeder. Anahtarı bir parola yöneticisinde saklayın ve dosyayı silin.

3. Sunucuyu aynı terminalde başlatın, sonra bağlantıyı açın:

   ```bash
   npm run server
   ```

Ajanlar, **People and roles** sayfasında bir yapay zekâ bağladıktan sonra yanıt verir. O zamana kadar sohbet onlarsız çalışır.

## Ekibiniz için kurun

Her şirketin kendi sunucusu ve kendi PostgreSQL veritabanı olur. Bir alan adınız ve Docker, Node.js 24 ile bu deponun bir kopyasını içeren bir Linux sunucunuz varsa tek komut veritabanını, sunucuyu, markanızı ve HTTPS'yi kurar:

```bash
npm run new-client -- acme --domain chat.acme.com --brand /srv/brands/acme --owner "Adınız"
```

Çalıştırmadan önce [kurulum kılavuzunu](docs/new-client.md) okuyun. Bu yol hâlâ pilot aşamasında: [yedeklemeyi ayarlayın](docs/backup.md) ve bir geri yüklemeyi deneyene kadar uydurma veriler kullanın. Docker Compose ile veya kaynaktan elle kurmak için [sunucu kılavuzuna](docs/server.md) bakın. Kubernetes için bir [Helm chart](charts/tucano/README.md) da var.

Bizim barındırmamızı isterseniz [hello@plik.chat](mailto:hello@plik.chat) adresine yazın.

## Belgeler

Çoğu İngilizcedir.

| Bunu yapmak için | Okuyun |
| --- | --- |
| Sunucu kurmak, güncellemek ve ayarlamak | [Sunucu](docs/server.md) |
| Ajan oluşturmak ve yapay zekâ bağlamak | [Ajanlar](docs/postgres-agents.md) |
| Diğer sistemleri bağlamak ve onayın nasıl işlediğini görmek | [Bağlayıcılar](docs/postgres-connectors.md) |
| Ajanların şirketin kendi veritabanından yanıt vermesini sağlamak | [Raporlar](docs/report-database.md) |
| Ajanların yalıtılmış bir bilgisayarda kod çalıştırmasına izin vermek | [Ajan bilgisayarları](docs/agent-computers.md) |
| Şirketinizin adını ve renklerini kullanmak | [Marka](docs/branding.md) |
| Masaüstü uygulamasını derlemek | [Masaüstü istemcisi](docs/desktop-client.md) |
| Kodun arkasındaki bir kararı anlamak | [Karar kayıtları](docs/adr), çoğu Portekizce |

Plik, Tucano'nun bir çatallaması olarak başladı. Bu adı `TUCANO_DATABASE_URL` gibi ayarlarda, daha eski bir ad olan `popos` adını ise kapsayıcı adlarında ve uygulama bağlantılarında görmeye devam edeceksiniz. Var olan kurulumlar çalışmayı sürdürsün diye bu adlar duruyor.

## Katkıda bulunun

Pull request açmadan önce [CONTRIBUTING.md](CONTRIBUTING.md) dosyasını okuyun. Hataları ve önerileri [Issues](https://github.com/hdoria/plik/issues) sayfasına yazın. Bir güvenlik sorunu bulursanız [SECURITY.md](SECURITY.md) dosyasını izleyin ve herkese açık bir issue açmayın.

## Yazarlar ve lisans

Plik'i [Hugo Doria](https://github.com/hdoria) ve [katkıda bulunanlar](https://github.com/hdoria/plik/graphs/contributors) geliştiriyor.

Plik, [Eduardo Machado](https://github.com/eduwxyz) ve Tucano'ya katkıda bulunanların geliştirdiği [Tucano](https://github.com/eduwxyz/tucano) üzerine kuruludur. Buradaki kodun önemli bir bölümü hâlâ onlarındır. Teşekkürler! Plik ayrı bir projedir ve Tucano ekibi ona destek vermez.

Kod [Apache Lisansı 2.0](LICENSE) altındadır: bildirimleri koruduğunuz sürece kullanabilir, değiştirebilir ve satabilirsiniz. [`native/whatsapp`](native/whatsapp) klasöründeki WhatsApp programı ayrıdır ve GPL-3.0 altındadır. Lisans, Plik adını ve logosunu kapsamaz. Atıflar [NOTICE](NOTICE) dosyasındadır.
