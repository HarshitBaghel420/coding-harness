import snow from 'cli-snow';
snow({size: {w: Number(process.argv[2]) || 70, h: 8}, count: 30, speed: 1, windPower: 0}, (_err, frame) => {
  process.stdout.write('\x1b[H\x1b[96m' + frame + '\x1b[0m\n  Snow Harness\n');
});
setTimeout(() => process.exit(0), 1200);
