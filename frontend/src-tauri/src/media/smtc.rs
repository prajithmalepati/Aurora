//! System Media Transport Controls: what Windows shows beside the volume and on the lock screen, and its media keys.

use std::time::Duration;

use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs, SystemMediaTransportControls,
    SystemMediaTransportControlsButton, SystemMediaTransportControlsButtonPressedEventArgs,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::core::{HSTRING, Result, factory};

use super::playing::{Button, Done, Picture, Press, Shown, System};

/// Windows takes the name and the icon it shows from the Start menu entry with the same id, which is the identifier the
/// installer puts there. To be called before there is a window.
pub(crate) fn name_program(identifier: &str) {
    // SAFETY: the string outlives the call, which copies it.
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(identifier)) } {
        log::info!("media controls: {e}");
    }
}

pub(crate) struct Controls(SystemMediaTransportControls);

impl Controls {
    pub(crate) fn new(window: HWND, press: Press) -> Result<Self> {
        let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        // SAFETY: Windows checks the handle.
        let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(window) }?;
        controls.SetIsPlayEnabled(true)?;
        controls.SetIsPauseEnabled(true)?;
        controls.SetIsNextEnabled(true)?;
        controls.SetIsPreviousEnabled(true)?;

        let on_button = press.clone();
        controls.ButtonPressed(&TypedEventHandler::<
            SystemMediaTransportControls,
            SystemMediaTransportControlsButtonPressedEventArgs,
        >::new(move |_, args| {
            match args.ok()?.Button()? {
                SystemMediaTransportControlsButton::Play => on_button(Button::Play),
                SystemMediaTransportControlsButton::Pause => on_button(Button::Pause),
                SystemMediaTransportControlsButton::Next => on_button(Button::Next),
                SystemMediaTransportControlsButton::Previous => on_button(Button::Previous),
                _ => {}
            }
            Ok(())
        }))?;
        controls.PlaybackPositionChangeRequested(&TypedEventHandler::<
            SystemMediaTransportControls,
            PlaybackPositionChangeRequestedEventArgs,
        >::new(move |_, args| {
            let to = Duration::from(args.ok()?.RequestedPlaybackPosition()?);
            press(Button::Seek { to: to.as_secs_f64() });
            Ok(())
        }))?;
        Ok(Self(controls))
    }
}

impl System for Controls {
    fn show(&mut self, shown: &Shown, picture: Picture) -> Done {
        let display = self.0.DisplayUpdater()?;
        display.SetType(MediaPlaybackType::Music)?;
        let song = display.MusicProperties()?;
        song.SetTitle(&HSTRING::from(&shown.song.title))?;
        song.SetArtist(&HSTRING::from(&shown.song.artist))?;
        song.SetAlbumTitle(&HSTRING::from(&shown.song.album))?;
        match picture {
            Picture::Same => {}
            Picture::None => display.SetThumbnail(None::<&RandomAccessStreamReference>)?,
            Picture::New(picture) => display.SetThumbnail(&stream(picture)?)?,
        }
        display.Update()?;
        self.0.SetPlaybackStatus(if shown.song.playing {
            MediaPlaybackStatus::Playing
        } else {
            MediaPlaybackStatus::Paused
        })?;
        self.place(shown)?;
        self.0.SetIsEnabled(true)?;
        Ok(())
    }

    fn place(&mut self, shown: &Shown) -> Done {
        let line = SystemMediaTransportControlsTimelineProperties::new()?;
        let length = TimeSpan::from(shown.length());
        line.SetStartTime(TimeSpan::default())?;
        line.SetMinSeekTime(TimeSpan::default())?;
        line.SetPosition(shown.place().into())?;
        line.SetMaxSeekTime(length)?;
        line.SetEndTime(length)?;
        self.0.UpdateTimelineProperties(&line)?;
        Ok(())
    }

    fn hide(&mut self) -> Done {
        self.0.SetPlaybackStatus(MediaPlaybackStatus::Closed)?;
        self.0.DisplayUpdater()?.ClearAll()?;
        self.0.SetIsEnabled(false)?;
        Ok(())
    }
}

fn stream(picture: &[u8]) -> Result<RandomAccessStreamReference> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(picture)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    RandomAccessStreamReference::CreateFromStream(&stream)
}
