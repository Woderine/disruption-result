# 80-window disruption prediction replay

This static viewer covers 3,633 archived shots in the 13868–23168 range. Use the
shot selector for the IP/CCIP and 80-window model probability curves, or download
the current shot as CSV. The numbered ZIP volumes contain ordinary CSVs for all
shots and can be extracted independently.

The fields are shot, time_ms, ip_ka, ccip_ka and probability. Time is relative to
the discharge time axis and expressed in milliseconds, at 0.001 ms resolution.
The CSV uses the union of the original signal sample times and the model window
end times. Blank values denote absent samples or unavailable predictions. Current
and probability values are preserved from the archived sources. Shot 22716 has
current waveforms and no valid probability values.

The viewer reads the selected member of a ZIP archive and decompresses it in
the browser. The per-shot download is an ordinary CSV.

The sidebar provides shot number, range, class, and alarm-result filters. Shot
detail shows the stored probability threshold and first alarm, and uses the IP
minimum-derivative time as the disruption reference. The 15 ms timely result
matches the local review panel for this evaluation convention.
