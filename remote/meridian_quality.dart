import 'dart:convert';

/// Session-local statistics. Frame counts and round-trip times arrive separately.
class MeridianQuality {
  MeridianQuality({this.direct, this.transport});

  final bool? direct;
  final String? transport;
  String? resolution;
  String get route => direct == null ? '连接中' : (direct! ? '直连' : '中继');
  static const window = 20;
  final _timeouts = <bool>[];
  final _changes = <int>[];
  bool _canProbe = true;
  int? _lastReplyMs;
  int? _lastFrameMs;
  int? _display;
  int _now = 0;
  int? latency;
  int? jitter;
  String? received;
  String? decoded;
  String? download;
  String? codec;
  int? bitrate;
  String? frameState;

  int get samples => _timeouts.length;
  bool get canProbe => _canProbe;
  int get misses => _timeouts.where((v) => v).length;

  double? get loss {
    if (!_canProbe || samples < 3 || misses == samples) return null;
    return misses * 100 / samples;
  }

  String get lossText {
    if (!_canProbe) return '不可测';
    if (samples < 3) return '采样中';
    final value = loss;
    if (value == null) return '无回包';
    return '${value.toStringAsFixed(value == value.round() ? 0 : 1)}%';
  }

  String get lastFrame {
    if (_lastFrameMs == null) return '等待首帧';
    final seconds = (_now - _lastFrameMs!) ~/ 1000;
    return seconds < 1 ? '刚刚' : '$seconds 秒前';
  }

  // A still image and a firewall that ignores ICMP are not signs of poor connectivity.
  int get bars {
    final ms = latency;
    if (ms == null) return 0;
    final variation = jitter ?? 0;
    final dropped = loss ?? 0;
    if (ms > 200 || variation > 60 || dropped >= 15) return 1;
    if (ms > 120 || variation > 30 || dropped >= 8) return 2;
    if (ms > 60 || variation > 15 || dropped > 0) return 3;
    return 4;
  }

  String get label => ['待测', '较差', '一般', '良好', '优秀'][bars];

  String? autoQuality() {
    if (direct == null || latency == null) return null;
    if (bars <= 2) return 'low';
    if (direct == true && bars == 4 && latency! < 45 && _changes.length >= 3) {
      return 'best';
    }
    return 'balanced';
  }

  void update(Map<String, dynamic> event, int? display, int nowMs) {
    _now = nowMs;
    if (_lastReplyMs != null && nowMs - _lastReplyMs! > 6000) {
      latency = jitter = bitrate = null;
      _changes.clear();
    }
    final delay = int.tryParse(event['delay'] ?? '');
    if (delay != null && delay > 0) {
      if (latency != null) {
        _changes.add((delay - latency!).abs());
        if (_changes.length > 10) _changes.removeAt(0);
        jitter = (_changes.reduce((a, b) => a + b) / _changes.length).round();
      }
      latency = delay;
      _lastReplyMs = nowMs;
    }
    final target = int.tryParse(event['target_bitrate'] ?? '');
    if (target != null) bitrate = target > 0 ? target : null;
    final format = event['codec_format'];
    if (format is String && format.isNotEmpty) codec = format;
    final raw = event['meridian_sample'];
    if (raw is! String || raw.isEmpty) return;
    final data = jsonDecode(raw) as Map<String, dynamic>;
    final duration = data['ms'] as int;
    if (duration <= 0) return;
    final bytes = data['bytes'] as int;
    download = bytes >= 125000
        ? '${(bytes / 125000).toStringAsFixed(2)} Mbps'
        : '${(bytes / 1024).toStringAsFixed(1)} KiB/s';
    final probe = data['probe'];
    if (probe == 'ok' || probe == 'timeout') {
      _canProbe = true;
      _timeouts.add(probe == 'timeout');
      if (samples > window) _timeouts.removeAt(0);
    } else if (probe == 'unavailable') {
      _canProbe = false;
      _timeouts.clear();
    }

    if (display != _display) {
      _display = display;
      _lastFrameMs = null;
    }
    final channels = data['frames'] as Map<String, dynamic>;
    final rows = display == null ? channels.values : [channels['$display']];
    int incoming = 0, output = 0;
    for (final row in rows) {
      if (row == null) continue;
      incoming += row[0] as int;
      output += row[1] as int;
    }
    if (output > 0) _lastFrameMs = nowMs;
    received = _rate(incoming, duration);
    decoded = _rate(output, duration);
    if (output > 0) {
      frameState = null;
    } else if (incoming > 0) {
      frameState = '等待解码';
    } else {
      frameState = _lastFrameMs == null ? '等待首帧' : '无新帧';
    }
  }

  String _rate(int count, int ms) {
    final rate = count * 1000 / ms;
    if (count == 0) return '0';
    if (rate < 0.95) return '<1';
    return rate < 5 && (rate - rate.round()).abs() >= 0.05
        ? rate.toStringAsFixed(1)
        : rate.round().toString();
  }
}
