import { useEffect, useRef, useState } from 'react';
import { Sun, Cloud, CloudRain, Snowflake } from 'lucide-react';

type Forecast = { current: { time: string; temperature_2m: number; weather_code: number }; daily: { temperature_2m_max: number[]; temperature_2m_min: number[] }; hourly: { time: string[]; temperature_2m: number[]; weather_code: number[] } };
export function WeatherGlyph({ code }: { code?: number }) {
  const Icon = code === undefined ? Cloud : code <= 1 ? Sun : code <= 48 ? Cloud : code >= 71 && code <= 77 ? Snowflake : CloudRain;
  return <Icon size={18} className="di-weather-icon" />;
}
export function useWidgetWeather() {
  const [location, setLocation] = useState('Your local forecast');
  const [data, setData] = useState<Forecast | null>(null);
  const [status, setStatus] = useState('Choose a city or use your location for the forecast.');
  const coords = useRef<{ latitude: number; longitude: number }>();
  const alive = useRef(true);
  const controller = useRef<AbortController>();
  const refresh = async () => {
    if (!coords.current) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const query = new URLSearchParams({ latitude: String(coords.current.latitude), longitude: String(coords.current.longitude), current: 'temperature_2m,weather_code', hourly: 'temperature_2m,weather_code', daily: 'temperature_2m_max,temperature_2m_min', timezone: 'auto', forecast_days: '1' });
      const res = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal: abort.signal });
      if (!res.ok) throw new Error('Weather unavailable');
      const next = await res.json() as Forecast;
      if (!Number.isFinite(next.current?.temperature_2m)) throw new Error('Weather unavailable');
      if (alive.current) { setData(next); setStatus(''); }
    } catch { if (alive.current) setStatus('Forecast unavailable. Please try again.'); }
    finally { clearTimeout(timer); }
  };
  const findCity = async (name: string) => {
    if (!name.trim()) return;
    setStatus('Finding city...');
    try {
      const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: name.trim(), count: '1', language: 'en', format: 'json' })}`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error('City unavailable');
      const result = (await res.json()).results?.[0];
      if (!alive.current) return;
      if (!result) { setStatus('City not found. Try a nearby city.'); return; }
      coords.current = { latitude: result.latitude, longitude: result.longitude };
      const label = [result.name, result.country].filter(Boolean).join(', ');
      setLocation(label);
      try { localStorage.setItem('sakhi.widget.weather', JSON.stringify({ ...coords.current, label })); } catch { /* optional */ }
      await refresh();
    } catch { if (alive.current) setStatus('Could not find that city. Please try again.'); }
  };
  const enable = () => {
    if (!navigator.geolocation) { setStatus('Location is unavailable on this device.'); return; }
    setStatus('Finding your local weather...');
    navigator.geolocation.getCurrentPosition(position => {
      if (!alive.current) return;
      setLocation('Your local forecast');
      try { localStorage.removeItem('sakhi.widget.weather'); } catch { /* optional */ }
      coords.current = { latitude: position.coords.latitude, longitude: position.coords.longitude };
      void refresh();
    }, () => { if (alive.current) setStatus('Location access is unavailable. Allow location access to load the forecast.'); }, { timeout: 10000, maximumAge: 300000 });
  };
  useEffect(() => {
    alive.current = true;
    try {
      const saved = JSON.parse(localStorage.getItem('sakhi.widget.weather') || 'null');
      if (saved && Number.isFinite(saved.latitude) && Number.isFinite(saved.longitude)) {
        coords.current = { latitude: saved.latitude, longitude: saved.longitude };
        setLocation(saved.label || 'Selected city'); void refresh();
      }
    } catch { /* no saved city */ }
    const timer = setInterval(() => void refresh(), 900000);
    return () => { alive.current = false; clearInterval(timer); controller.current?.abort(); };
  }, []);
  return { data, status, enable, findCity, location, change: () => setData(null) };
}
export function WidgetWeather({ weather }: { weather: ReturnType<typeof useWidgetWeather> }) {
  const { data, status, enable } = weather;
  const [city, setCity] = useState('');
  if (!data) return <div className="di-weather-empty"><WeatherGlyph /><span className="di-panel-eyebrow">Local weather</span><p className="di-panel-status">{status}</p><form className="di-city-form" onSubmit={e => { e.preventDefault(); void weather.findCity(city); }}><input aria-label="Weather city" placeholder="Enter your city" value={city} onChange={e => setCity(e.target.value)} /><button type="submit" disabled={!city.trim()}>Find</button></form><button className="di-location-button" onClick={enable}>Use my location</button><span className="di-weather-credit">Forecast by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a></span></div>;
  const code = data.current.weather_code;
  const description = code <= 1 ? 'Clear skies' : code <= 3 ? 'Cloudy' : code <= 48 ? 'Foggy' : code >= 71 && code <= 77 ? 'Snow' : code >= 95 ? 'Thunderstorms' : 'Rain';
  const hour = Number(data.current.time.slice(11, 13));
  return <div className="di-weather-widget"><div className="di-weather-top"><div className="di-weather-info"><span className="di-panel-eyebrow">{weather.location}</span><span className="di-weather-temp">{Math.round(data.current.temperature_2m)}°</span></div><WeatherGlyph code={code} /></div><span className="di-weather-desc">{description} · H:{Math.round(data.daily.temperature_2m_max[0])}° L:{Math.round(data.daily.temperature_2m_min[0])}°</span><div className="di-weather-hourly">{data.hourly.time.slice(hour, hour + 5).map((time, i) => <div className="di-hourly-item" key={time}><span>{i === 0 ? 'Now' : time.slice(11, 16)}</span><WeatherGlyph code={data.hourly.weather_code[hour + i]} /><span>{Math.round(data.hourly.temperature_2m[hour + i])}°</span></div>)}</div>{status && <span className="di-panel-status">{status}</span>}<span className="di-weather-credit">Forecast by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> · <button className="di-weather-change" onClick={weather.change}>Change city</button></span></div>;
}
