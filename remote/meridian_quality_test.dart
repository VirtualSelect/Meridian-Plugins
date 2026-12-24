import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../lib/meridian_quality.dart';
import '../lib/meridian_quality_widget.dart';

Map<String, dynamic> sample(String probe,
    {Map<String, List<int>> frames = const {
      '0': [30, 30]
    },
    int elapsed = 1000}) {
  return {
    'meridian_sample': jsonEncode({
      'ms': elapsed,
      'bytes': 250000,
      'frames': frames,
      'probe': probe,
    }),
    'codec_format': 'H265',
    'delay': '',
    'target_bitrate': '',
  };
}

Map<String, dynamic> delay(int value) =>
    {'delay': '$value', 'target_bitrate': '2083', 'meridian_sample': ''};

void main() {
  test('keeps independent samples, bounds the window and expires stale replies',
      () {
    final q = MeridianQuality(direct: true);
    for (var i = 0; i < 20; i++) {
      q.update(sample(i == 0 ? 'timeout' : 'ok'), 0, i * 2000);
    }
    q.update(delay(25), 0, 39000);
    q.update(delay(33), 0, 40000);
    expect(q.lossText, '5%');
    expect(q.jitter, 8);
    expect(q.bars, 3);
    expect(q.bitrate, 2083);
    q.update(sample('ok'), 0, 41000);
    expect(q.samples, 20);
    expect(q.lossText, '0%');
    expect(q.bars, 4);
    q.update(sample(''), 0, 48000);
    expect(q.latency, isNull);
    expect(q.jitter, isNull);
    expect(q.autoQuality(), isNull);
    expect(q.samples, 20);
  });

  test('blocked probes and unsupported transports never report zero loss', () {
    final q = MeridianQuality(direct: false);
    q.update(delay(26), 0, 0);
    expect(q.lossText, '采样中');
    for (var i = 0; i < 4; i++) {
      q.update(sample('timeout'), 0, i * 1000);
    }
    expect(q.loss, isNull);
    expect(q.lossText, '无回包');
    expect(q.bars, 4);
    q.update(sample('unavailable'), 0, 4100);
    expect(q.samples, 0);
    expect(q.lossText, '不可测');
  });

  test('distinguishes a still display from received but undecoded video', () {
    final q = MeridianQuality(direct: true);
    q.update(sample('', frames: {}), 0, 0);
    expect(q.frameState, '等待首帧');
    q.update(
        sample('ok',
            frames: {
              '0': [1, 1]
            },
            elapsed: 1001),
        0,
        1001);
    expect(q.decoded, '1');
    q.update(delay(32), 0, 1050);
    q.update(
        sample('', frames: {
          '0': [0, 0],
          '1': [25, 25]
        }),
        0,
        2001);
    expect(q.frameState, '无新帧');
    expect(q.latency, 32);
    expect(q.lastFrame, '1 秒前');
    q.update(
        sample('ok', frames: {
          '1': [10, 0]
        }),
        1,
        3001);
    expect(q.received, '10');
    expect(q.frameState, '等待解码');
    q.update(
        sample('', frames: {
          '0': [1, 1],
          '1': [5, 4]
        }),
        null,
        4001);
    expect(q.received, '6');
    expect(q.decoded, '5');
    expect(q.frameState, isNull);
  });

  test('auto mode caps relay quality and responds to jitter and loss', () {
    for (final direct in [false, true]) {
      final q = MeridianQuality(direct: direct);
      for (int i = 0; i < 4; i++) {
        q.update(delay(30), 0, 1000 * i);
      }
      expect(q.autoQuality(), direct ? 'best' : 'balanced');
      for (int i = 0; i < 5; i++) {
        q.update(sample(i == 4 ? 'timeout' : 'ok'), 0, 3100 + i);
      }
      expect(q.lossText, '20%');
      expect(q.autoQuality(), 'low');
      q.update(sample('unavailable'), 0, 4000);
      q.update(delay(200), 0, 4900);
      q.update(delay(30), 0, 5100);
      expect(q.jitter, 68);
      expect(q.autoQuality(), 'low');
    }
  });

  testWidgets(
      'live details, independent reconnect state, small vertical toolbar',
      (tester) async {
    final changes = ValueNotifier<int>(0);
    addTearDown(changes.dispose);
    var q = MeridianQuality(direct: false, transport: 'Relay')
      ..resolution = '1920 × 1080';
    for (int i = 0; i < 5; i++) {
      q.update(sample('ok'), 0, i * 2000);
    }
    q.update(delay(41), 0, 8100);
    Future<void> mount(Size size, bool horizontal) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = size;
      await tester.pumpWidget(MaterialApp(
        theme: ThemeData.dark(),
        home: Scaffold(
            body: Align(
                alignment: Alignment.topCenter,
                child: MeridianQualityButton(
                    changes: changes, read: () => q, horizontal: horizontal))),
      ));
      await tester.pumpAndSettle();
    }

    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await mount(const Size(1280, 720), true);
    final buttonWidth =
        tester.getSize(find.byType(MeridianQualityButton)).width;
    expect(find.textContaining('丢包 0%'), findsOneWidget);
    expect(find.textContaining('30 FPS'), findsOneWidget);
    await tester.tap(find.byType(MeridianQualityButton));
    await tester.pumpAndSettle();
    expect(find.text('探测丢包率'), findsOneWidget);
    expect(find.text('1920 × 1080'), findsOneWidget);
    expect(find.text('2.00 Mbps'), findsOneWidget);
    q.update(delay(125), 0, 9100);
    changes.value++;
    await tester.pumpAndSettle();
    expect(find.text('84 ms'), findsOneWidget);
    expect(find.text('125 ms'), findsNWidgets(2));
    q = MeridianQuality();
    changes.value++;
    await tester.pumpAndSettle();
    expect(find.text('125 ms'), findsNothing);
    expect(find.text('待测'), findsOneWidget);
    expect(
        tester.getSize(find.byType(MeridianQualityButton)).width, buttonWidth);
    await tester.tapAt(const Offset(20, 640));
    await tester.pumpAndSettle();
    expect(find.text('探测丢包率'), findsNothing);
    await mount(const Size(370, 540), false);
    expect(tester.getSize(find.byType(MeridianQualityButton)).width, 32);
    await tester.tap(find.byType(MeridianQualityButton));
    await tester.pumpAndSettle();
    expect(find.text('连接质量'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
