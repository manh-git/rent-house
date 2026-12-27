import React from 'react';
import { View, StyleSheet, Platform, Pressable, Text, Linking } from 'react-native';
import { WebView } from 'react-native-webview';

interface OSMMapViewProps {
  lat: number;
  lng: number;
  height?: number;
}

type TileProvider = {
  name: string;
  url: string;
  subdomains?: string;
  attribution: string;
  maxZoom: number;
};

// Tile server không cần API key, xếp theo thứ tự ưu tiên.
// - tile.openstreetmap.org hay bị chặn DNS ở VN
// - basemaps.cartocdn.com nay trả tile in chữ "KEY REQUIRED" khi không có key
// Component tự đổi sang provider kế tiếp khi tile lỗi nên mất một server vẫn xem được bản đồ.
const PROVIDERS: TileProvider[] = [
  {
    name: 'OpenStreetMap (DE)',
    url: 'https://{s}.tile.openstreetmap.de/{z}/{x}/{y}.png',
    subdomains: 'abc',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
  {
    name: 'Esri World Street Map',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
    maxZoom: 19,
  },
  {
    name: 'OpenTopoMap',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    subdomains: 'abc',
    attribution: '&copy; OpenStreetMap contributors, SRTM | &copy; OpenTopoMap (CC-BY-SA)',
    maxZoom: 17,
  },
];

const googleMapsUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

export function OSMMapView({ lat, lng, height = 200 }: OSMMapViewProps) {
  // Chuỗi HTML nằm trong hàm riêng để trình biên dịch không quét nhầm thành JSX
  const htmlContent = buildMapHtml(lat, lng);

  return (
    <View style={[styles.container, { height }]}>
      {Platform.OS === 'web' ? (
        <iframe
          srcDoc={htmlContent}
          style={{ width: '100%', height: '100%', border: 'none' }}
          title="Bản đồ vị trí phòng"
        />
      ) : (
        <WebView
          source={{ html: htmlContent }}
          style={styles.webview}
          scrollEnabled={false}
          javaScriptEnabled
          originWhitelist={['*']}
        />
      )}
      <Pressable
        onPress={() => Linking.openURL(googleMapsUrl(lat, lng)).catch(() => {})}
        style={styles.openButton}
        accessibilityRole="link"
        accessibilityLabel="Mở vị trí bằng Google Maps"
      >
        <Text style={styles.openButtonText}>Google Maps ↗</Text>
      </Pressable>
    </View>
  );
}

function buildMapHtml(lat: number, lng: number): string {
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
      <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { width: 100%; height: 100%; background: #eef1f5; }
        #map { width: 100%; height: 100%; }
        #fallback {
          display: none;
          position: absolute; inset: 0;
          align-items: center; justify-content: center; flex-direction: column;
          gap: 6px; padding: 16px; text-align: center;
          font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
          color: #475569; font-size: 13px; background: #eef1f5;
        }
        #fallback b { color: #1e293b; font-size: 14px; }
        #fallback a { color: #4f46e5; text-decoration: none; font-weight: 600; }
      </style>
    </head>
    <body>
      <div id="map"></div>
      <div id="fallback">
        <b>Không tải được bản đồ</b>
        <div>Toạ độ: ${lat.toFixed(5)}, ${lng.toFixed(5)}</div>
        <a href="${googleMapsUrl(lat, lng)}" target="_blank" rel="noopener">Mở bằng Google Maps</a>
      </div>
      <script>
        (function () {
          var providers = ${JSON.stringify(PROVIDERS)};
          var idx = -1, layer = null, failedTiles = 0, switching = false;

          function showFallback() {
            document.getElementById('fallback').style.display = 'flex';
          }

          // Leaflet tải từ CDN: nếu CDN bị chặn thì báo ngay thay vì khung trắng
          if (typeof L === 'undefined') { showFallback(); return; }

          var map = L.map('map', { zoomControl: true }).setView([${lat}, ${lng}], 16);
          L.marker([${lat}, ${lng}]).addTo(map);

          function useProvider(i) {
            if (i >= providers.length) { showFallback(); return; }
            idx = i;
            failedTiles = 0;

            if (layer) { map.removeLayer(layer); layer = null; }

            var p = providers[i];
            var options = {
              maxZoom: p.maxZoom || 19,
              attribution: p.attribution,
              crossOrigin: true
            };
            if (p.subdomains) options.subdomains = p.subdomains;

            var current = L.tileLayer(p.url, options);
            layer = current;

            var loaded = 0;
            current.on('tileload', function () { loaded++; });

            current.on('tileerror', function () {
              if (switching) return;
              failedTiles++;
              // 3 tile lỗi => server này không dùng được, chuyển sang server kế tiếp
              if (failedTiles >= 3) {
                switching = true;
                setTimeout(function () { switching = false; useProvider(idx + 1); }, 50);
              }
            });

            // Một số mạng chặn tile mà không trả lỗi (request treo) => tự đổi server
            setTimeout(function () {
              if (layer === current && loaded === 0 && !switching) {
                switching = true;
                setTimeout(function () { switching = false; useProvider(idx + 1); }, 50);
              }
            }, 8000);

            current.addTo(map);
          }

          useProvider(0);

          // WebView/iframe có thể đo chiều cao muộn hơn lúc Leaflet khởi tạo
          setTimeout(function () { map.invalidateSize(); }, 300);
          window.addEventListener('resize', function () { map.invalidateSize(); });
        })();
      </script>
    </body>
    </html>
  `.trim();
}

const styles = StyleSheet.create({
  container: { borderRadius: 12, overflow: 'hidden', backgroundColor: '#eef1f5' },
  webview: { flex: 1, backgroundColor: '#eef1f5' },
  openButton: {
    position: 'absolute',
    top: 8,
    right: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.12)',
  },
  openButtonText: { fontSize: 11, fontWeight: '600', color: '#4f46e5' },
});